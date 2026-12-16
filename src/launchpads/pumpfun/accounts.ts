import { PublicKey } from "@solana/web3.js";
import { MPL_TOKEN_METADATA, PUMP_PROGRAM } from "./constants.ts";

export function bondingCurvePda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bonding-curve"), mint.toBuffer()],
    PUMP_PROGRAM,
  )[0];
}

export function mintAuthorityPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("mint-authority")], PUMP_PROGRAM)[0];
}

export function creatorVaultPda(creator: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("creator-vault"), creator.toBuffer()],
    PUMP_PROGRAM,
  )[0];
}

export function metadataPda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), MPL_TOKEN_METADATA.toBuffer(), mint.toBuffer()],
    MPL_TOKEN_METADATA,
  )[0];
}
