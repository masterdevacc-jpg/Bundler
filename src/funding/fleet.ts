import "dotenv/config";
import { Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connection } from "../rpc/connection.ts";
import { loadTreasury } from "./treasury.ts";
import { recordFundingEdge } from "../db/fundingEvents.ts";
import { launchWallets } from "./targets.ts";

const FLEET_PATH = "wallets.replacement.json";
const FLEET_SIZE = 20;
const PREFUND_MIN = 20_000_000n; // 0.02 SOL
const PREFUND_MAX = 50_000_000n; // 0.05 SOL
const HOP_FEE = 5000n;

type StoredWallet = { address: string; secret: number[] };

function rand(min: bigint, max: bigint): bigint {
  return min + BigInt(Math.floor(Math.random() * Number(max - min + 1n)));
}

export function loadFleet(path = FLEET_PATH): Keypair[] {
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as StoredWallet[]).map((w) => Keypair.fromSecretKey(Uint8Array.from(w.secret)));
}

function saveFleet(wallets: Keypair[], path = FLEET_PATH): void {
  writeFileSync(path, JSON.stringify(wallets.map((k) => ({ address: k.publicKey.toBase58(), secret: Array.from(k.secretKey) })), null, 2));
}

async function send(from: Keypair, to: PublicKey, lamports: bigint): Promise<string> {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: Number(lamports) }));
  return sendAndConfirmTransaction(connection, tx, [from], { commitment: "confirmed" });
}

/**
 * Generate a replacement fleet of 20 wallet, pre-fund each 0.02-0.05 SOL through its own
 * single-use hop, and give each a couple of small transfers so it carries some history.
 * Stored separately from wallets.json. Age is short by design for this test.
 */
async function main(): Promise<void> {
  const treasury = loadTreasury();
  const wallets = Array.from({ length: FLEET_SIZE }, () => Keypair.generate());
  saveFleet(wallets);
  console.log(`treasury: ${treasury.publicKey.toBase58()}`);
  console.log(`fleet:    ${wallets.length} wallets -> ${FLEET_PATH}\n`);

  const launch = new Set(launchWallets().map((w) => w.publicKey.toBase58()));

  for (const wallet of wallets) {
    const hop = Keypair.generate();
    const target = wallet.publicKey;
    const amount = rand(PREFUND_MIN, PREFUND_MAX);
    const hopFunding = amount + HOP_FEE;

    const treasuryTx = await send(treasury, hop.publicKey, hopFunding);
    recordFundingEdge({ source: treasury.publicKey.toBase58(), destination: hop.publicKey.toBase58(), lamports: hopFunding, signature: treasuryTx, hop: hop.publicKey.toBase58() });
    const hopTx = await send(hop, target, amount);
    recordFundingEdge({ source: hop.publicKey.toBase58(), destination: target.toBase58(), lamports: amount, signature: hopTx, hop: hop.publicKey.toBase58() });

    // a couple of small transfers for history (never to a launch wallet, so the graph stays clean)
    for (let i = 0; i < 2; i++) {
      let to = Keypair.generate().publicKey;
      let guard = 0;
      while (launch.has(to.toBase58()) && guard++ < 10) to = Keypair.generate().publicKey;
      await send(wallet, to, 1_000_000n + BigInt(i) * 500_000n);
    }
    console.log(`  ${target.toBase58()}  prefunded ${amount} lamports  <- hop ${hop.publicKey.toBase58()}`);
  }

  console.log(`\nDone. Replacement fleet of ${wallets.length} funded and warmed.`);
}

main().catch((err) => {
  console.error("\nFleet build failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
