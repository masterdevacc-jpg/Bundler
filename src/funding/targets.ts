import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";

/** The wallets that launch together: the dev wallet plus `buyerCount` buyers (from config/launch.json). */
export function launchTargets(): PublicKey[] {
  const wallets = JSON.parse(readFileSync("wallets.json", "utf8")) as { address: string }[];
  let buyerCount = 3;
  try {
    const cfg = JSON.parse(readFileSync("config/launch.json", "utf8")) as { buyerCount?: number };
    if (typeof cfg.buyerCount === "number") buyerCount = cfg.buyerCount;
  } catch {
    // no config file; fall back to 3 buyers
  }
  return wallets.slice(0, 1 + buyerCount).map((wallet) => new PublicKey(wallet.address));
}
