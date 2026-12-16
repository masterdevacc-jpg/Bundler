import { Keypair } from "@solana/web3.js";
import { writeFileSync } from "node:fs";

const DEFAULT_COUNT = 3;

function parseCount(arg: string | undefined): number {
  if (arg === undefined) return DEFAULT_COUNT;
  const count = Number(arg);
  if (!Number.isInteger(count) || count < 1) {
    console.error(`Invalid wallet count "${arg}". Usage: npm run wallet:gen -- <count>  (positive integer, default ${DEFAULT_COUNT})`);
    process.exit(1);
  }
  return count;
}

const COUNT = parseCount(process.argv[2]);

const wallets = Array.from({ length: COUNT }, () => {
  const kp = Keypair.generate();
  return { address: kp.publicKey.toBase58(), secret: Array.from(kp.secretKey) };
});

writeFileSync("wallets.json", JSON.stringify(wallets, null, 2));

for (const w of wallets) console.log(w.address);
console.log(`\nWrote ${COUNT} wallets to wallets.json`);
