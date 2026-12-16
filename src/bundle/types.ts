import type { VersionedTransaction } from "@solana/web3.js";

export type SignedBundle = VersionedTransaction[];

export type SubmitResult = {
  bundleId: string;
  endpoint: string;
};
