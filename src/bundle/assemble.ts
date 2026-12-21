import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildCreateIx } from "../launchpads/pumpfun/create.ts";
import { buildBuyIx } from "../launchpads/pumpfun/buy.ts";
import { feeConfigPda } from "../launchpads/pumpfun/accounts.ts";
import { FEE_RECIPIENT, GLOBAL, TOKEN_TOTAL_SUPPLY } from "../launchpads/pumpfun/constants.ts";
import { buildTipIx, buildTx, sign } from "./tx.ts";
import { tipAccountQueue, tipLamports } from "./tip.ts";
import type { SignedBundle } from "./types.ts";

const MAX_BUYERS_PER_BUNDLE = 3;
// Initial pump.fun bonding curve reserves. The dev buy lands first on a fresh
// curve, so its token output is deterministic given these values.
const INITIAL_VIRTUAL_SOL_RESERVES = 30_000_000_000n;
const INITIAL_VIRTUAL_TOKEN_RESERVES = 1_073_000_000_000_000n;

// Fallback total trade fee (bps) when the on-chain fee_config can't be read.
const DEFAULT_FEE_BPS = 125n;

// fee_config layout: disc(8) + bump(1) + admin(32) + flat_fees(lp, protocol, creator = 24) = 65
// bytes, then fee_tiers (u32 length @65; first tier @69 = market_cap u128(16) + fees(24)).
const FEE_TIERS_LEN_OFFSET = 65;
const FEE_TIER0_BASE = 69;
// GLOBAL.fee_recipient: disc(8) + initialized(1) + authority(32) = offset 41.
const GLOBAL_FEE_RECIPIENT_OFFSET = 41;

// Slippage headroom: charge the intended amount but allow the buy to spend up to 1.15x.
const SOL_HEADROOM_NUM = 115n;
const SOL_HEADROOM_DEN = 100n;

export type AssembleOpts = {
  connection: Connection;
  dev: Keypair;
  mint: Keypair;
  buyers: Keypair[];
  lamportsPerBuyer: bigint;
  devBuyLamports: bigint;
  /** When set, the dev buy is sized to this percent of the total supply (overrides devBuyLamports). */
  devBuyPct?: number;
  /** When set, size the buyers so the launch reaches this many tokens (dev buy fixed). */
  targetTokens?: bigint;
  tipLamports: number;
  name: string;
  symbol: string;
  uri: string;
  /** When false, no tip tx is added (the ladder builds one tip per bundle instead). */
  includeTip?: boolean;
};

/** Cap the SOL a buy may spend, with headroom over the intended amount. */
function withHeadroom(lamports: bigint): bigint {
  return (lamports * SOL_HEADROOM_NUM) / SOL_HEADROOM_DEN;
}

/** Total trade fee (bps) = protocol + creator from fee_config's first tier; DEFAULT_FEE_BPS if unreadable. */
export async function readFeeBps(connection: Connection): Promise<bigint> {
  try {
    const info = await connection.getAccountInfo(feeConfigPda());
    if (!info || info.data.length < FEE_TIER0_BASE + 40) return DEFAULT_FEE_BPS;
    if (info.data.readUInt32LE(FEE_TIERS_LEN_OFFSET) < 1) return DEFAULT_FEE_BPS;
    const protocol = info.data.readBigUInt64LE(FEE_TIER0_BASE + 24);
    const creator = info.data.readBigUInt64LE(FEE_TIER0_BASE + 32);
    return protocol + creator;
  } catch {
    return DEFAULT_FEE_BPS;
  }
}

/** GLOBAL.fee_recipient at build time; the FEE_RECIPIENT constant if it can't be read. */
export async function readFeeRecipient(connection: Connection): Promise<PublicKey> {
  try {
    const info = await connection.getAccountInfo(GLOBAL);
    if (!info || info.data.length < GLOBAL_FEE_RECIPIENT_OFFSET + 32) return FEE_RECIPIENT;
    return new PublicKey(info.data.subarray(GLOBAL_FEE_RECIPIENT_OFFSET, GLOBAL_FEE_RECIPIENT_OFFSET + 32));
  } catch {
    return FEE_RECIPIENT;
  }
}

/** Tokens out for `solLamports` (fee included) on a curve with the given virtual reserves. */
function tokensForSol(solLamports: bigint, feeBps: bigint, vSol: bigint, vToken: bigint): bigint {
  const solIn = (solLamports * 10_000n) / (10_000n + feeBps);
  return (vToken * solIn) / (vSol + solIn);
}

/** SOL (fee included) that buys `targetTokens` as the first buy on a fresh curve. */
function solForFreshTokens(targetTokens: bigint, feeBps: bigint): bigint {
  const solIn = (targetTokens * INITIAL_VIRTUAL_SOL_RESERVES) / (INITIAL_VIRTUAL_TOKEN_RESERVES - targetTokens);
  return (solIn * (10_000n + feeBps)) / 10_000n;
}

/** Cumulative tokens for a dev buy + `buyerCount` equal buyer buys on a fresh curve. */
function simulateTokens(devLamports: bigint, perBuyer: bigint, buyerCount: number, feeBps: bigint): bigint {
  let vSol = INITIAL_VIRTUAL_SOL_RESERVES;
  let vToken = INITIAL_VIRTUAL_TOKEN_RESERVES;
  const step = (sol: bigint): bigint => {
    const solIn = (sol * 10_000n) / (10_000n + feeBps);
    const out = (vToken * solIn) / (vSol + solIn);
    vSol += solIn;
    vToken -= out;
    return out;
  };
  let tokens = step(devLamports);
  for (let i = 0; i < buyerCount; i++) tokens += step(perBuyer);
  return tokens;
}

/** Per-buyer SOL that reaches `targetTokens` (dev buy fixed), by binary search. */
function solForTargetTokens(devLamports: bigint, buyerCount: number, targetTokens: bigint, feeBps: bigint): bigint {
  if (buyerCount <= 0) return 0n;
  let low = 0n;
  let high = 100_000_000_000n; // 100 SOL upper bound for the search
  for (let i = 0; i < 64; i++) {
    const mid = (low + high) / 2n;
    if (simulateTokens(devLamports, mid, buyerCount, feeBps) < targetTokens) low = mid + 1n;
    else high = mid;
  }
  return low;
}

function buyIxs(
  mint: PublicKey,
  buyer: PublicKey,
  creator: PublicKey,
  feeRecipient: PublicKey,
  tokenAmount: bigint,
  maxSolCost: bigint,
): TransactionInstruction[] {
  return [
    createAssociatedTokenAccountIdempotentInstruction(
      buyer,
      getAssociatedTokenAddressSync(mint, buyer),
      buyer,
      mint,
    ),
    buildBuyIx({ mint, buyer, creator, feeRecipient, tokenAmount, maxSolCost }),
  ];
}

export async function assembleBundle(opts: AssembleOpts): Promise<SignedBundle> {
  const { connection, dev, mint, buyers } = opts;

  const creator = dev.publicKey;
  const mintKey = mint.publicKey;
  const feeBps = await readFeeBps(connection);
  const feeRecipient = await readFeeRecipient(connection);

  const devLamports =
    opts.devBuyPct && opts.devBuyPct > 0
      ? solForFreshTokens((BigInt(Math.round(opts.devBuyPct * 100)) * TOKEN_TOTAL_SUPPLY) / 10_000n, feeBps)
      : opts.devBuyLamports;

  const perBuyer = opts.targetTokens
    ? solForTargetTokens(devLamports, buyers.length, opts.targetTokens, feeBps)
    : opts.lamportsPerBuyer;

  // Walk the curve in bundle order (dev buy, then each buyer) so every buy asks for the exact
  // token amount its SOL buys; maxSolCost carries the headroom on top.
  let vSol = INITIAL_VIRTUAL_SOL_RESERVES;
  let vToken = INITIAL_VIRTUAL_TOKEN_RESERVES;
  const step = (solLamports: bigint): bigint => {
    const solIn = (solLamports * 10_000n) / (10_000n + feeBps);
    const tokensOut = (vToken * solIn) / (vSol + solIn);
    vSol += solIn;
    vToken -= tokensOut;
    return tokensOut;
  };

  const devTokens = step(devLamports);
  const buyerBuys = buyers.map((buyer) => ({ buyer, tokens: step(perBuyer) }));

  const createTx = buildTx(connection, creator, [
    buildCreateIx({ mint, creator, name: opts.name, symbol: opts.symbol, uri: opts.uri }),
    ...buyIxs(mintKey, creator, creator, feeRecipient, devTokens, withHeadroom(devLamports)),
  ]).then((tx) => sign(tx, [dev, mint]));

  const buyerTxs = buyerBuys.map(({ buyer, tokens }) =>
    buildTx(
      connection,
      buyer.publicKey,
      buyIxs(mintKey, buyer.publicKey, creator, feeRecipient, tokens, withHeadroom(perBuyer)),
    ).then((tx) => sign(tx, [buyer])),
  );

  const tipAccount = new PublicKey(tipAccountQueue()[0]);
  const tipTx = buildTx(connection, creator, [
    buildTipIx(creator, tipAccount, tipLamports(opts.tipLamports)),
  ]).then((tx) => sign(tx, [dev]));

  return Promise.all(opts.includeTip === false ? [createTx, ...buyerTxs] : [createTx, ...buyerTxs, tipTx]);
}
