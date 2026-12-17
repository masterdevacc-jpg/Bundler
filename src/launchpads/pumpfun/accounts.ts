import { PublicKey } from "@solana/web3.js";
import { FEE_PROGRAM, MPL_TOKEN_METADATA, PUMP_PROGRAM } from "./constants.ts";

export function bondingCurvePda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bonding-curve"), mint.toBuffer()],
    PUMP_PROGRAM,
  )[0];
}

// The "v2" bonding curve (readonly), appended to buy/sell as account 16. Verified exact
// against live mainnet buys: normal coins derive it under PUMP_PROGRAM (mayhem coins
// derive the same seed under the Mayhem program). Passed uninitialized right after create.
export function bondingCurveV2Pda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bonding-curve-v2"), mint.toBuffer()],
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

// Seeds below verified against a live mainnet buy (4Fv4vAyh…), accounts 12-14.
export function globalVolumeAccumulatorPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("global_volume_accumulator")], PUMP_PROGRAM)[0];
}

export function userVolumeAccumulatorPda(user: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user_volume_accumulator"), user.toBuffer()],
    PUMP_PROGRAM,
  )[0];
}

export function feeConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("fee_config"), PUMP_PROGRAM.toBuffer()], FEE_PROGRAM)[0];
}

export function metadataPda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), MPL_TOKEN_METADATA.toBuffer(), mint.toBuffer()],
    MPL_TOKEN_METADATA,
  )[0];
}
