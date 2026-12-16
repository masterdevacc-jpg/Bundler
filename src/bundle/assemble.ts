import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildCreateIx } from "../launchpads/pumpfun/create.ts";
import { buildBuyIx } from "../launchpads/pumpfun/buy.ts";
import { buildTipIx, buildTx, sign } from "./tx.ts";
import { tipAccountQueue, tipLamports } from "./tip.ts";
import type { SignedBundle } from "./types.ts";

const MAX_BUYERS = 3;

// Initial pump.fun bonding curve reserves. The dev buy lands first on a fresh
// curve, so its token output is deterministic given these values.
const INITIAL_VIRTUAL_SOL_RESERVES = 30_000_000_000n;
const INITIAL_VIRTUAL_TOKEN_RESERVES = 1_073_000_000_000_000n;
const FEE_BPS = 100n;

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

/** Tokens out for `maxSolCost` lamports (fee included) on a fresh curve. */
function initialCurveTokensOut(maxSolCost: bigint): bigint {
  const solIn = (maxSolCost * 10_000n) / (10_000n + FEE_BPS);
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

  const createTx = buildTx(connection, creator, [
    buildCreateIx({ mint, creator, name: opts.name, symbol: opts.symbol, uri: opts.uri }),
    ...buyIxs(mintKey, creator, creator, initialCurveTokensOut(opts.devBuyLamports), opts.devBuyLamports),
  ]).then((tx) => sign(tx, [dev, mint]));

  const buyerTxs = buyers.map((buyer) =>
    buildTx(
      connection,
      buyer.publicKey,
      buyIxs(mintKey, buyer.publicKey, creator, opts.tokenAmountPerBuyer, opts.lamportsPerBuyer),
    ).then((tx) => sign(tx, [buyer])),
  );

  const tipAccount = new PublicKey(tipAccountQueue()[0]);
  const tipTx = buildTx(connection, creator, [
    buildTipIx(creator, tipAccount, tipLamports(opts.tipLamports)),
  ]).then((tx) => sign(tx, [dev]));

  return Promise.all([createTx, ...buyerTxs, tipTx]);
}
