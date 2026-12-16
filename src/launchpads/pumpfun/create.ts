import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { borshString, discriminator } from "./discriminator.ts";
import { EVENT_AUTHORITY, GLOBAL, MPL_TOKEN_METADATA, PUMP_PROGRAM, RENT } from "./constants.ts";
import { bondingCurvePda, metadataPda, mintAuthorityPda } from "./accounts.ts";

export type CreateArgs = {
  mint: Keypair;
  creator: PublicKey;
  name: string;
  symbol: string;
  uri: string;
};

export function buildCreateIx({ mint, creator, name, symbol, uri }: CreateArgs): TransactionInstruction {
  const bondingCurve = bondingCurvePda(mint.publicKey);
  const associatedBondingCurve = getAssociatedTokenAddressSync(bondingCurve, mintAuthorityPda(), true);

  const data = Buffer.concat([
    discriminator("create"),
    borshString(name),
    borshString(symbol),
    borshString(uri),
    creator.toBuffer(),
  ]);

  const keys = [
    { pubkey: mint.publicKey, isSigner: true, isWritable: true },
    { pubkey: mintAuthorityPda(), isSigner: false, isWritable: false },
    { pubkey: bondingCurve, isSigner: false, isWritable: true },
    { pubkey: associatedBondingCurve, isSigner: false, isWritable: true },
    { pubkey: GLOBAL, isSigner: false, isWritable: false },
    { pubkey: metadataPda(mint.publicKey), isSigner: false, isWritable: true },
    { pubkey: creator, isSigner: true, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: RENT, isSigner: false, isWritable: false },
    { pubkey: EVENT_AUTHORITY, isSigner: false, isWritable: false },
    { pubkey: PUMP_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: MPL_TOKEN_METADATA, isSigner: false, isWritable: false },
  ];

  return new TransactionInstruction({ programId: PUMP_PROGRAM, keys, data });
}
