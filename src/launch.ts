import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { connection } from "./rpc/connection.ts";
import { loadWallets } from "./wallet/load.ts";
import { sol } from "./bundle/plan.ts";
import { planLadder, printLadder } from "./bundle/ladder.ts";
import { submitBundle, waitForBundle } from "./bundle/submit.ts";
import { uploadMetadata } from "./metadata.ts";
import { auditWallets, printAudit } from "./funding/auditor.ts";
import { launchTargets } from "./funding/targets.ts";

const LAMPORTS_PER_SOL = 1_000_000_000;

type LaunchConfig = {
  name: string;
  symbol: string;
  imagePath: string;
  buyerCount: number;
  devBuyLamports: number;
  devBuyPct?: number;
  lamportsPerBuyer: number;
  tipLamports: number;
  maxTotalSol: number;
  block0Buyers: number;
  ladderBlocks: number;
  walletsPerBlock: number;
  tipFloorPercentile: number;
  targetSupplyPct: number;
  supplyBandPct: number;
  ladderBlockOrder?: number[];
  description?: string;
  metadataUri?: string;
};

function loadConfig(path = "config/launch.json"): LaunchConfig {
  return JSON.parse(readFileSync(path, "utf8")) as LaunchConfig;
}

/** Wait for the next slot so the next ladder bundle lands in the next block. */
async function waitForNextSlot(previous: number): Promise<number> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const slot = await connection.getSlot("confirmed");
    if (slot > previous) return slot;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return previous;
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const wallets = loadWallets();

  const dev = wallets[0];
  if (!dev) throw new Error("wallets.json has no dev wallet");

  const buyers = wallets.slice(1, 1 + cfg.buyerCount);
  if (buyers.length < cfg.buyerCount) {
    throw new Error(`need ${cfg.buyerCount} buyer wallets, found ${buyers.length}`);
  }

  const mint = Keypair.generate();
  console.log(`dev:    ${dev.publicKey.toBase58()}`);
  console.log(`mint:   ${mint.publicKey.toBase58()} (throwaway)`);
  console.log(`buyers: ${buyers.length}`);

  console.log("\n=== METADATA ===");
  const metadataUri =
    cfg.metadataUri ??
    (await uploadMetadata({
      name: cfg.name,
      symbol: cfg.symbol,
      description: cfg.description ?? cfg.name,
      imagePath: cfg.imagePath,
    }));
  console.log(`metadataUri: ${metadataUri}${cfg.metadataUri ? " (from config)" : ""}`);

  // Preflight FIRST, then build the ladder right before the submit loop, so every bundle carries a
  // fresh blockhash (bundles pre-built before the 2-3 min audit go stale and are rejected).
  console.log("\n=== PREFLIGHT: funding audit ===");
  const audit = await auditWallets(launchTargets());
  printAudit(audit);
  if (!audit.ok) {
    throw new Error("preflight failed: a funder feeds more than one target wallet");
  }

  const plan = await planLadder(
    {
      connection,
      dev,
      mint,
      buyers,
      lamportsPerBuyer: BigInt(cfg.lamportsPerBuyer),
      devBuyLamports: BigInt(cfg.devBuyLamports),
      devBuyPct: cfg.devBuyPct,
      tipLamports: cfg.tipLamports,
      name: cfg.name,
      symbol: cfg.symbol,
      uri: metadataUri,
    },
    { block0Buyers: cfg.block0Buyers, ladderBlocks: cfg.ladderBlocks, tipFloorPercentile: cfg.tipFloorPercentile, targetSupplyPct: cfg.targetSupplyPct, supplyBandPct: cfg.supplyBandPct, walletsPerBlock: cfg.walletsPerBlock, blockOrder: cfg.ladderBlockOrder },
  );
  const total = printLadder(plan, cfg.tipFloorPercentile);

  const maxTotalLamports = BigInt(Math.round(cfg.maxTotalSol * LAMPORTS_PER_SOL));
  console.log(`\nmaxTotalSol: ${cfg.maxTotalSol} SOL (${maxTotalLamports} lamports)`);
  if (total > maxTotalLamports) {
    throw new Error(`aborting: total committed ${sol(total)} exceeds maxTotalSol ${cfg.maxTotalSol} SOL`);
  }

  console.log("\n=== SUBMIT LADDER ===");
  const ordered = [...plan.bundles].sort((a, b) => a.block - b.block);
  let slot = await connection.getSlot("confirmed");
  for (const [i, bundle] of ordered.entries()) {
    if (i > 0) slot = await waitForNextSlot(slot);
    const { bundleId, endpoint } = await submitBundle(bundle.txs);
    console.log(`block ${bundle.block}: sent ${bundleId} via ${endpoint}`);
    const landed = await waitForBundle(bundleId);
    console.log(`  ${landed ? "landed" : "did NOT land"}`);
  }

  console.log("\n=== BALANCES ===");
  for (const wallet of [dev, ...buyers]) {
    const balance = await connection.getBalance(wallet.publicKey);
    console.log(`  ${wallet.publicKey.toBase58()}  ${sol(BigInt(balance))}`);
  }

  console.log(`\nmint: ${mint.publicKey.toBase58()}`);
}

main().catch((err) => {
  console.error("\nLaunch aborted:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
