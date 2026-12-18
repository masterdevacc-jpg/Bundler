import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { borshU64, discriminator } from "./discriminator.ts";
import { BUYBACK_FEE_RECIPIENTS, EVENT_AUTHORITY, FEE_PROGRAM, GLOBAL, PUMP_PROGRAM } from "./constants.ts";
import { bondingCurvePda, bondingCurveV2Pda, creatorVaultPda, feeConfigPda } from "./accounts.ts";

export type SellArgs = {
  mint: PublicKey;
  seller: PublicKey;
  creator: PublicKey;
  feeRecipient: PublicKey;
  tokenAmount: bigint;
  minSolOutput: bigint;
};

/** One of the 8 buyback fee recipients; any is valid, so pick one at random per sell. */
function pickBuybackFeeRecipient(): PublicKey {
  return BUYBACK_FEE_RECIPIENTS[Math.floor(Math.random() * BUYBACK_FEE_RECIPIENTS.length)];
}

/**
 * `sell` instruction. Layout verified against a live mainnet sell (16 accounts, 24-byte data):
 * IDL accounts 0-13, then the "v2" bonding curve (readonly) and a buyback fee recipient (writable).
 * Data is disc(8) + amount(u64) + minSolOutput(u64), with no trailing flag.
 */
export function buildSellIx({ mint, seller, creator, feeRecipient, tokenAmount, minSolOutput }: SellArgs): TransactionInstruction {
  const bondingCurve = bondingCurvePda(mint);

  const data = Buffer.concat([discriminator("sell"), borshU64(tokenAmount), borshU64(minSolOutput)]);

  const keys = [
    { pubkey: GLOBAL, isSigner: false, isWritable: false },
    { pubkey: feeRecipient, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: bondingCurve, isSigner: false, isWritable: true },
    { pubkey: getAssociatedTokenAddressSync(mint, bondingCurve, true), isSigner: false, isWritable: true },
    { pubkey: getAssociatedTokenAddressSync(mint, seller), isSigner: false, isWritable: true },
    { pubkey: seller, isSigner: true, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: creatorVaultPda(creator), isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: EVENT_AUTHORITY, isSigner: false, isWritable: false },
    { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: feeConfigPda(), isSigner: false, isWritable: false },
    { pubkey: FEE_PROGRAM, isSigner: false, isWritable: false },
    // Accounts 14-15: the "v2" bonding curve (readonly) and a buyback fee recipient
    // (writable). Mirrors buy's accounts 16-17.
    { pubkey: bondingCurveV2Pda(mint), isSigner: false, isWritable: false },
    { pubkey: pickBuybackFeeRecipient(), isSigner: false, isWritable: true },
  ];

  return new TransactionInstruction({ programId: PUMP_PROGRAM, keys, data });
}
