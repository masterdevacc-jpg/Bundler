import "dotenv/config";
import { pathToFileURL } from "node:url";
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

const TRANSIENT_SEND_ERROR = /may not be used to pay transaction fees|insufficient funds for rent/i;

/** A wallet funded moments ago lags the simulation bank, so retry the next send a few times. */
async function sendRetrying(from: Keypair, to: PublicKey, lamports: bigint): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send(from, to, lamports);
    } catch (err) {
      if (attempt >= 6 || !TRANSIENT_SEND_ERROR.test(String(err))) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

/**
 * Generate a replacement fleet of 20 wallet, pre-fund each 0.02-0.05 SOL through its own
 * single-use hop, and give each a couple of small transfers so it carries some history.
 * Stored separately from wallets.json. Age is short by design for this test.
 */
async function main(): Promise<void> {
  const treasury = loadTreasury();
  const existing = loadFleet();
  const wallets = existing.length > 0 ? existing : Array.from({ length: FLEET_SIZE }, () => Keypair.generate());
  saveFleet(wallets);
  console.log(`treasury: ${treasury.publicKey.toBase58()}`);
  console.log(`fleet:    ${wallets.length} wallets (${existing.length > 0 ? "resumed" : "new"}) -> ${FLEET_PATH}\n`);

  const launch = new Set(launchWallets().map((w) => w.publicKey.toBase58()));

  for (const wallet of wallets) {
    const current = BigInt(await connection.getBalance(wallet.publicKey));
    if (current >= PREFUND_MIN) {
      console.log(`  ${wallet.publicKey.toBase58()}  already funded (${current})`);
      continue;
    }

    const hop = Keypair.generate();
    const target = wallet.publicKey;
    const amount = rand(PREFUND_MIN, PREFUND_MAX);
    const hopFunding = amount + HOP_FEE;

    const treasuryTx = await send(treasury, hop.publicKey, hopFunding);
    recordFundingEdge({ source: treasury.publicKey.toBase58(), destination: hop.publicKey.toBase58(), lamports: hopFunding, signature: treasuryTx, hop: hop.publicKey.toBase58() });
    const hopTx = await sendRetrying(hop, target, amount);
    recordFundingEdge({ source: hop.publicKey.toBase58(), destination: target.toBase58(), lamports: amount, signature: hopTx, hop: hop.publicKey.toBase58() });

    // a couple of small transfers for history (never to a launch wallet, so the graph stays clean)
    for (let i = 0; i < 2; i++) {
      let to = Keypair.generate().publicKey;
      let guard = 0;
      while (launch.has(to.toBase58()) && guard++ < 10) to = Keypair.generate().publicKey;
      await sendRetrying(wallet, to, 1_000_000n + BigInt(i) * 500_000n);
    }
    console.log(`  ${target.toBase58()}  prefunded ${amount} lamports  <- hop ${hop.publicKey.toBase58()}`);
  }

  console.log(`\nDone. Replacement fleet of ${wallets.length} funded and warmed.`);
}

// Only run the CLI when this file is executed directly — importing it (for loadFleet) must not
// trigger a funding run.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("\nFleet build failed:");
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
