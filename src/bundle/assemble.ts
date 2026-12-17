import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildCreateIx } from "../launchpads/pumpfun/create.ts";
import { buildBuyIx } from "../launchpads/pumpfun/buy.ts";
import { feeConfigPda } from "../launchpads/pumpfun/accounts.ts";
import { buildTipIx, buildTx, sign } from "./tx.ts";
import { tipAccountQueue, tipLamports } from "./tip.ts";
import type { SignedBundle } from "./types.ts";

const MAX_BUYERS = 3;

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

// Slippage headroom: charge the intended amount but allow the buy to spend up to 1.15x.
const SOL_HEADROOM_NUM = 115n;
const SOL_HEADROOM_DEN = 100n;

export type AssembleOpts = {
  connection: Connection;
  dev: Keypair;
  mint: Keypair;
  buyers: Keypair[];
  lamportsPerBuyer: bigint;
  tokenAmountPerBuyer: bigint;
  devBuyLamports: bigint;
  tipLamports: number;
  name: string;
  symbol: string;
  uri: string;
};

/** Cap the SOL a buy may spend, with headroom over the intended amount. */
function withHeadroom(lamports: bigint): bigint {
  return (lamports * SOL_HEADROOM_NUM) / SOL_HEADROOM_DEN;
}

/** Total trade fee (bps) = protocol + creator from fee_config's first tier; DEFAULT_FEE_BPS if unreadable. */
async function readFeeBps(connection: Connection): Promise<bigint> {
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

/** Tokens out for `maxSolCost` lamports (fee included) on a fresh curve. */
function initialCurveTokensOut(maxSolCost: bigint, feeBps: bigint): bigint {
  const solIn = (maxSolCost * 10_000n) / (10_000n + feeBps);
  return (INITIAL_VIRTUAL_TOKEN_RESERVES * solIn) / (INITIAL_VIRTUAL_SOL_RESERVES + solIn);
}

function buyIxs(
  mint: PublicKey,
  buyer: PublicKey,
  creator: PublicKey,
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
    buildBuyIx({ mint, buyer, creator, tokenAmount, maxSolCost }),
  ];
}

export async function assembleBundle(opts: AssembleOpts): Promise<SignedBundle> {
  const { connection, dev, mint, buyers } = opts;

  if (buyers.length > MAX_BUYERS) {
    throw new Error(`max ${MAX_BUYERS} buyers per bundle, got ${buyers.length}`);
  }

  const creator = dev.publicKey;
  const mintKey = mint.publicKey;
  const feeBps = await readFeeBps(connection);

  const createTx = buildTx(connection, creator, [
    buildCreateIx({ mint, creator, name: opts.name, symbol: opts.symbol, uri: opts.uri }),
    ...buyIxs(mintKey, creator, creator, initialCurveTokensOut(opts.devBuyLamports, feeBps), withHeadroom(opts.devBuyLamports)),
  ]).then((tx) => sign(tx, [dev, mint]));

  const buyerTxs = buyers.map((buyer) =>
    buildTx(
      connection,
      buyer.publicKey,
      buyIxs(mintKey, buyer.publicKey, creator, opts.tokenAmountPerBuyer, withHeadroom(opts.lamportsPerBuyer)),
    ).then((tx) => sign(tx, [buyer])),
  );

  const tipAccount = new PublicKey(tipAccountQueue()[0]);
  const tipTx = buildTx(connection, creator, [
    buildTipIx(creator, tipAccount, tipLamports(opts.tipLamports)),
  ]).then((tx) => sign(tx, [dev]));

  return Promise.all([createTx, ...buyerTxs, tipTx]);
}
