import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";

type StoredWallet = { address: string; secret: number[] };

export function loadWallets(path = "wallets.json"): Keypair[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as StoredWallet[];
  return raw.map((w) => Keypair.fromSecretKey(Uint8Array.from(w.secret)));
}
