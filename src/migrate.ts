import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { connection } from "./rpc/connection.ts";
import { loadFleet } from "./funding/fleet.ts";
import { launchWallets } from "./funding/targets.ts";
import { buildSellIx } from "./launchpads/pumpfun/sell.ts";
import { buildBuyIx } from "./launchpads/pumpfun/buy.ts";
import { bondingCurvePda } from "./launchpads/pumpfun/accounts.ts";
import { buildTipIx, buildTx, sign } from "./bundle/tx.ts";
import { tipAccountQueue } from "./bundle/tip.ts";
import { submitBundle, waitForBundle } from "./bundle/submit.ts";
import { readFeeBps, readFeeRecipient } from "./bundle/assemble.ts";
import { readDetector } from "./detector.ts";
import { fetchTipFloorLamports } from "./bundle/tipfloor.ts";

const STATE_PATH = process.env.MIGRATION_STATE?.trim() || "state/migration.json";
const MAX_BUNDLES = 20;
const TIP_MULTIPLIER = 6;
const LEG_RESERVE_LAMPORTS = 20_000n; // left in a replacement for its fee + a little headroom

type MigState = {
  mint: string;
  bundleIndex: number;
  soldTokens: string;
  boughtTokens: string;
  drainedWallets: string[];
  launchWindowBundlerPct: number | null;
  finalBundlerPct: number | null;
  netSupplyDriftPct: number | null;
  haltReason: string | null;
};

function loadState(path: string): MigState | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as MigState;
}
function saveState(state: MigState, path = STATE_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2));
}

/** Tokens out for `solLamports` (fee included) on a live curve with the given virtual reserves. */
function tokensForSol(solLamports: bigint, feeBps: bigint, vSol: bigint, vToken: bigint): bigint {
  const solIn = (solLamports * 10_000n) / (10_000n + feeBps);
  return (vToken * solIn) / (vSol + solIn);
}

async function curveReserves(mint: PublicKey): Promise<{ vSol: bigint; vToken: bigint }> {
  const info = await connection.getAccountInfo(bondingCurvePda(mint));
  if (!info) throw new Error(`bonding curve not found for ${mint.toBase58()}`);
  return { vToken: info.data.readBigUInt64LE(8), vSol: info.data.readBigUInt64LE(16) };
}

async function held(owner: PublicKey, mint: PublicKey): Promise<bigint> {
  try {
    return BigInt((await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner))).value.amount);
  } catch {
    return 0n;
  }
}

type Leg = { side: "sell"; wallet: Keypair; tokens: bigint } | { side: "buy"; wallet: Keypair; tokens: bigint; maxSol: bigint };

async function buildLegTx(leg: Leg, mint: PublicKey, creator: PublicKey, feeRecipient: PublicKey): Promise<VersionedTransaction> {
  const ix =
    leg.side === "sell"
      ? buildSellIx({ mint, seller: leg.wallet.publicKey, creator, feeRecipient, tokenAmount: leg.tokens, minSolOutput: 0n })
      : buildBuyIx({ mint, buyer: leg.wallet.publicKey, creator, feeRecipient, tokenAmount: leg.tokens, maxSolCost: leg.maxSol });
  return sign(await buildTx(connection, leg.wallet.publicKey, [ix]), [leg.wallet]);
}

type DetectorReading = { bundlerPct: number | null; snipersPct: number | null; insidersPct: number | null; topHolderPct: number | null };

/**
 * The migration stops the moment any of these is true, measured with the position still held:
 * insiders non-zero, net supply drift over 1%, or the detector green (bundler <= bundlerGreenPct
 * AND top10 <= 15). The 20-bundle cap is the loop condition.
 */
function stopReason(d: DetectorReading, bundlerGreenPct: number, driftPct: number | null): string | null {
  if (d.insidersPct !== null && d.insidersPct > 0) return "insiders non-zero";
  if (driftPct !== null && driftPct > 1) return "net supply drift over 1%";
  if (d.bundlerPct !== null && d.topHolderPct !== null && d.bundlerPct <= bundlerGreenPct && d.topHolderPct <= 15) {
    return `detector green (bundler ${d.bundlerPct}% <= ${bundlerGreenPct}%, top10 ${d.topHolderPct}% <= 15%)`;
  }
  return null;
}

async function main(): Promise<void> {
  const mintArg = process.argv[2];
  if (!mintArg) throw new Error("usage: npm run migrate -- <mint>");
  const mint = new PublicKey(mintArg);

  const launch = launchWallets();
  const creator = launch[0].publicKey;
  const fleet = loadFleet();
  if (fleet.length === 0) throw new Error("no replacement fleet — build it first");

  const feeRecipient = await readFeeRecipient(connection);
  const feeBps = await readFeeBps(connection);

  const state: MigState = loadState(STATE_PATH) ?? {
    mint: mint.toBase58(), bundleIndex: 0, soldTokens: "0", boughtTokens: "0", drainedWallets: [],
    launchWindowBundlerPct: null, finalBundlerPct: null, netSupplyDriftPct: null, haltReason: null,
  };
  saveState(state);

  let bundlerGreenPct = 5;
  try {
    const cfg = JSON.parse(readFileSync("config/launch.json", "utf8")) as { bundlerGreenPct?: number };
    if (typeof cfg.bundlerGreenPct === "number") bundlerGreenPct = cfg.bundlerGreenPct;
  } catch {
    // default 5
  }
  console.log(`migrate ${mint.toBase58()} — resuming at bundle ${state.bundleIndex}, bundlerGreenPct ${bundlerGreenPct}`);
  let replacementCursor = Math.min(state.bundleIndex * 2, Math.max(0, fleet.length - 1));

  for (; state.bundleIndex < MAX_BUNDLES; ) {
    if (state.bundleIndex > 0 && state.bundleIndex % 4 === 0) {
      const det = await readDetector(state.mint);
      state.launchWindowBundlerPct = state.launchWindowBundlerPct ?? det.bundlerPct;
      state.finalBundlerPct = det.bundlerPct;
      console.log(`[detector] bundle ${state.bundleIndex}: bundler=${det.bundlerPct} snipers=${det.snipersPct} insiders=${det.insidersPct} top10=${det.topHolderPct}`);
      const reason = stopReason(det, bundlerGreenPct, state.netSupplyDriftPct);
      if (reason) {
        state.haltReason = reason;
        saveState(state);
        break;
      }
    }

    const { vSol, vToken } = await curveReserves(mint);
    const sources: { wallet: Keypair; amount: bigint }[] = [];
    for (const w of launch) {
      const amount = await held(w.publicKey, mint);
      if (amount > 0n) sources.push({ wallet: w, amount });
    }
    const replacements = fleet.filter((f) => !state.drainedWallets.includes(f.publicKey.toBase58()));
    if (sources.length < 2 || replacements.length < 2) {
      state.haltReason = "no sources/replacements left to pair";
      saveState(state);
      break;
    }

    const legs: Leg[] = [];
    for (let k = 0; k < 2; k++) {
      const source = sources[k];
      const repl = replacements[replacementCursor % replacements.length];
      replacementCursor++;
      const replBal = BigInt(await connection.getBalance(repl.publicKey));
      const maxSol = replBal > LEG_RESERVE_LAMPORTS ? replBal - LEG_RESERVE_LAMPORTS : 0n;
      if (maxSol <= 0n) { state.haltReason = "replacement has no SOL"; break; }
      // matched token amount: sell N from the launch wallet, buy the same N into the replacement
      let tokens = tokensForSol(maxSol, feeBps, vSol, vToken);
      if (tokens > source.amount) tokens = source.amount;
      legs.push({ side: "sell", wallet: source.wallet, tokens });
      legs.push({ side: "buy", wallet: repl, tokens, maxSol });
    }
    if (legs.length < 4) { state.haltReason = state.haltReason ?? "could not build both pairs"; saveState(state); break; }

    // 5-tx bundle: sell A, buy B, sell C, buy D, tip (high multiplier for the migration window)
    const tipLamports = Number((await fetchTipFloorLamports(95)) * BigInt(TIP_MULTIPLIER));
    const tipTx = sign(
      await buildTx(connection, creator, [buildTipIx(creator, new PublicKey(tipAccountQueue()[0]), tipLamports)]),
      [launch[0]],
    );
    const txs: VersionedTransaction[] = [];
    for (const leg of legs) txs.push(await buildLegTx(leg, mint, creator, feeRecipient));
    txs.push(tipTx);

    // per-leg guard: retry this bundle up to 3x, then halt at a safe point and report
    let landed = false;
    for (let attempt = 1; attempt <= 3 && !landed; attempt++) {
      try {
        const { bundleId, endpoint } = await submitBundle(txs);
        landed = await waitForBundle(bundleId);
        console.log(`bundle ${state.bundleIndex}: attempt ${attempt} ${landed ? "landed" : "did not land"} (${endpoint})`);
      } catch (err) {
        console.log(`bundle ${state.bundleIndex}: attempt ${attempt} failed: ${err instanceof Error ? err.message.split("\n")[0] : err}`);
      }
    }
    if (!landed) {
      state.haltReason = "3 failed attempts on one bundle";
      saveState(state);
      break;
    }

    const soldNow = legs.filter((l) => l.side === "sell").reduce((s, l) => s + l.tokens, 0n);
    const boughtNow = legs.filter((l) => l.side === "buy").reduce((s, l) => s + l.tokens, 0n);
    state.soldTokens = (BigInt(state.soldTokens) + soldNow).toString();
    state.boughtTokens = (BigInt(state.boughtTokens) + boughtNow).toString();
    for (const leg of legs) {
      if (leg.side === "sell" && (await held(leg.wallet.publicKey, mint)) === 0n && !state.drainedWallets.includes(leg.wallet.publicKey.toBase58())) {
        state.drainedWallets.push(leg.wallet.publicKey.toBase58());
      }
    }
    state.bundleIndex++;
    state.netSupplyDriftPct = BigInt(state.soldTokens) > 0n
      ? Number(((BigInt(state.soldTokens) - BigInt(state.boughtTokens)) * 10_000n) / BigInt(state.soldTokens)) / 100
      : 0;
    saveState(state);
    console.log(`bundle ${state.bundleIndex - 1} done: sold ${soldNow} bought ${boughtNow} | drift ${state.netSupplyDriftPct}% | drained ${state.drainedWallets.length}`);
    if (state.netSupplyDriftPct !== null && state.netSupplyDriftPct > 1) {
      state.haltReason = "net supply drift over 1%";
      saveState(state);
      break;
    }
  }

  if (state.haltReason === null) state.haltReason = `reached MAX_BUNDLES (${MAX_BUNDLES})`;
  const finalSold = BigInt(state.soldTokens);
  state.netSupplyDriftPct = finalSold > 0n
    ? Number(((finalSold - BigInt(state.boughtTokens)) * 10_000n) / finalSold) / 100
    : 0;
  state.finalBundlerPct = state.finalBundlerPct ?? state.launchWindowBundlerPct;
  saveState(state);
  console.log(`\nmigration finished: bundles=${state.bundleIndex} sold=${state.soldTokens} bought=${state.boughtTokens} drift=${state.netSupplyDriftPct}% drained=${state.drainedWallets.length}`);
  console.log(`halt reason: ${state.haltReason}`);
  console.log(`state: ${STATE_PATH}`);
}

main().catch((err) => {
  console.error("\nMigration failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
