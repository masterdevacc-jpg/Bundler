import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { borshU64, discriminator } from "./discriminator.ts";
import { BUYBACK_FEE_RECIPIENTS, EVENT_AUTHORITY, FEE_PROGRAM, GLOBAL, PUMP_PROGRAM } from "./constants.ts";
import {
  bondingCurvePda,
  bondingCurveV2Pda,
  creatorVaultPda,
  feeConfigPda,
  globalVolumeAccumulatorPda,
  userVolumeAccumulatorPda,
} from "./accounts.ts";

export type BuyArgs = {
  mint: PublicKey;
  buyer: PublicKey;
  creator: PublicKey;
  feeRecipient: PublicKey;
  tokenAmount: bigint;
  maxSolCost: bigint;
};

/** One of the 8 buyback fee recipients; any is valid, so pick one at random per buy. */
function pickBuybackFeeRecipient(): PublicKey {
  return BUYBACK_FEE_RECIPIENTS[Math.floor(Math.random() * BUYBACK_FEE_RECIPIENTS.length)];
}

export function buildBuyIx({ mint, buyer, creator, feeRecipient, tokenAmount, maxSolCost }: BuyArgs): TransactionInstruction {
  const bondingCurve = bondingCurvePda(mint);

  // Data: 8-byte discriminator + amount(u64) + maxSolCost(u64) + one trailing flag byte
  // (25 bytes total). Confirmed against live buys, which end in 0x00 (the 0x01 variant just
  // tracks volume); 0x00 suits a legacy mint.
  const data = Buffer.concat([discriminator("buy"), borshU64(tokenAmount), borshU64(maxSolCost), Buffer.from([0])]);

  const keys = [
    { pubkey: GLOBAL, isSigner: false, isWritable: false },
    { pubkey: feeRecipient, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: bondingCurve, isSigner: false, isWritable: true },
    { pubkey: getAssociatedTokenAddressSync(mint, bondingCurve, true), isSigner: false, isWritable: true },
    { pubkey: getAssociatedTokenAddressSync(mint, buyer), isSigner: false, isWritable: true },
    { pubkey: buyer, isSigner: true, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: creatorVaultPda(creator), isSigner: false, isWritable: true },
    { pubkey: EVENT_AUTHORITY, isSigner: false, isWritable: false },
    { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: globalVolumeAccumulatorPda(), isSigner: false, isWritable: true },
    { pubkey: userVolumeAccumulatorPda(buyer), isSigner: false, isWritable: true },
    { pubkey: feeConfigPda(), isSigner: false, isWritable: false },
    { pubkey: FEE_PROGRAM, isSigner: false, isWritable: false },
    // Accounts 16-17: the "v2" bonding curve (readonly) and a buyback fee recipient
    // (writable). Omitting the buyback recipient makes the program fail BuybackFeeRecipientMissing.
    { pubkey: bondingCurveV2Pda(mint), isSigner: false, isWritable: false },
    { pubkey: pickBuybackFeeRecipient(), isSigner: false, isWritable: true },
  ];

  return new TransactionInstruction({ programId: PUMP_PROGRAM, keys, data });
}
