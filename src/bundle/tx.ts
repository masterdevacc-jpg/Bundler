import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  Signer,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { jitter } from "./random.ts";

export async function buildTx(
  connection: Connection,
  payer: PublicKey,
  ixs: TransactionInstruction[],
): Promise<VersionedTransaction> {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");

  const instructions = [
    // The create + dev-buy tx (with a Metaplex CPI and a long metadata URI) needs ~210k CU,
    // so keep the limit comfortably above that; a low jittered limit fails ProgramFailedToComplete.
    ComputeBudgetProgram.setComputeUnitLimit({ units: jitter(400_000, 0.1) }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: jitter(50_000, 0.4) }),
    ...ixs,
  ];

  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message();

  return new VersionedTransaction(message);
}

export function buildTipIx(from: PublicKey, to: PublicKey, lamports: number): TransactionInstruction {
  return SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports });
}

export function sign(tx: VersionedTransaction, signers: Signer[]): VersionedTransaction {
  tx.sign(signers);
  return tx;
}
