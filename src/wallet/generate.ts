import { Keypair } from "@solana/web3.js";
import { writeFileSync } from "node:fs";

const COUNT = 3;

const wallets = Array.from({ length: COUNT }, () => {
  const kp = Keypair.generate();
  return { address: kp.publicKey.toBase58(), secret: Array.from(kp.secretKey) };
});

writeFileSync("wallets.json", JSON.stringify(wallets, null, 2));

for (const w of wallets) console.log(w.address);
console.log(`\nWrote ${COUNT} wallets to wallets.json`);
