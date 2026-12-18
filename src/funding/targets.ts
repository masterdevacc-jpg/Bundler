import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";

type StoredWallet = { address: string; secret: number[] };

function buyerCount(): number {
  try {
    const cfg = JSON.parse(readFileSync("config/launch.json", "utf8")) as { buyerCount?: number };
    if (typeof cfg.buyerCount === "number") return cfg.buyerCount;
  } catch {
    // no config file; fall back to 3 buyers
  }
  return 3;
}

/** Keypairs of the wallets that launch together: the dev wallet plus `buyerCount` buyers. */
export function launchWallets(path = "wallets.json"): Keypair[] {
  const wallets = JSON.parse(readFileSync(path, "utf8")) as StoredWallet[];
  return wallets.slice(0, 1 + buyerCount()).map((wallet) => Keypair.fromSecretKey(Uint8Array.from(wallet.secret)));
}

/** Public keys of the launch wallets. */
export function launchTargets(): PublicKey[] {
  return launchWallets().map((wallet) => wallet.publicKey);
}
