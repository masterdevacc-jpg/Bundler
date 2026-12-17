import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { borshU64, discriminator } from "./discriminator.ts";
import { EVENT_AUTHORITY, FEE_PROGRAM, FEE_RECIPIENT, GLOBAL, PUMP_PROGRAM } from "./constants.ts";
import {
  bondingCurvePda,
  creatorVaultPda,
  feeConfigPda,
  globalVolumeAccumulatorPda,
  userVolumeAccumulatorPda,
} from "./accounts.ts";

export type BuyArgs = {
  mint: PublicKey;
  buyer: PublicKey;
  creator: PublicKey;
  tokenAmount: bigint;
  maxSolCost: bigint;
};

export function buildBuyIx({ mint, buyer, creator, tokenAmount, maxSolCost }: BuyArgs): TransactionInstruction {
  const bondingCurve = bondingCurvePda(mint);

  // Trailing byte: optional flag seen in live buys (25-byte data). 0x00 = off; assumed off for a legacy mint.
  const data = Buffer.concat([discriminator("buy"), borshU64(tokenAmount), borshU64(maxSolCost), Buffer.from([0])]);

  const keys = [
    { pubkey: GLOBAL, isSigner: false, isWritable: false },
    { pubkey: FEE_RECIPIENT, isSigner: false, isWritable: true },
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
    // Live buys pass two more accounts here (16, 17); seeds not yet identified, so omitted.
  ];

  return new TransactionInstruction({ programId: PUMP_PROGRAM, keys, data });
}
