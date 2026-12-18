import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { connection } from "../rpc/connection.ts";
import { loadWallets } from "../wallet/load.ts";

const STATE_PATH = process.env.WARM_STATE?.trim() || "state/warm_queue.json";
const MIN_ACTIONS = 3;
const MAX_ACTIONS = 10;
const MIN_DAYS = 4;
const MAX_DAYS = 14;
const DAY_MS = 86_400_000;
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP_QUOTE = "https://lite-api.jup.ag/swap/v1/quote";
const JUP_SWAP = "https://lite-api.jup.ag/swap/v1/swap";

type ActionType = "sol-transfer" | "dust" | "swap";
type WarmAction = {
  id: string;
  type: ActionType;
  dueTs: number;
  amount: number;
  to?: string;
  done: boolean;
  signature?: string;
};
type WarmState = Record<string, WarmAction[]>;

function loadState(): WarmState {
  if (!existsSync(STATE_PATH)) return {};
  return JSON.parse(readFileSync(STATE_PATH, "utf8")) as WarmState;
}

function saveState(state: WarmState): void {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function randInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function randomAddress(): string {
  return Keypair.generate().publicKey.toBase58();
}

/** 3-10 actions: the first batch is due now, the rest stay spread over a 4-14 day window. */
function planWallet(): WarmAction[] {
  const count = randInt(MIN_ACTIONS, MAX_ACTIONS);
  const firstBatch = Math.max(1, Math.ceil(count / 3));
  const span = randInt(MIN_DAYS, MAX_DAYS) * DAY_MS;
  const now = Date.now();
  const swapAt = randInt(0, count - 1);

  return Array.from({ length: count }, (_, i) => {
    // First batch: due immediately. Later batches: a random point over the next 4-14 days.
    const dueTs = i < firstBatch ? now : now + Math.floor(Math.random() * span);
    if (i === swapAt) {
      return { id: `${dueTs}-swap-${i}`, type: "swap", dueTs, amount: randInt(2_000_000, 8_000_000), done: false };
    }
    const dust = Math.random() < 0.5;
    return {
      id: `${dueTs}-${dust ? "dust" : "transfer"}-${i}`,
      type: dust ? "dust" : "sol-transfer",
      dueTs,
      amount: dust ? randInt(1_000, 50_000) : randInt(200_000, 2_000_000),
      to: randomAddress(),
      done: false,
    };
  });
}

async function transfer(wallet: Keypair, to: PublicKey, lamports: number): Promise<string> {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: to, lamports }));
  return sendAndConfirmTransaction(connection, tx, [wallet], { commitment: "confirmed" });
}

/** One small SOL -> USDC swap via Jupiter, so the wallet has a real swap in its history. */
async function jupiterSwap(wallet: Keypair, lamports: number): Promise<string> {
  const quoteRes = await fetch(
    `${JUP_QUOTE}?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=${lamports}&slippageBps=100&restrictIntermediateTokens=true`,
  );
  if (!quoteRes.ok) throw new Error(`Jupiter quote failed (HTTP ${quoteRes.status})`);
  const quote = await quoteRes.json();

  const swapRes = await fetch(JUP_SWAP, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: wallet.publicKey.toBase58(), wrapAndUnwrapSol: true }),
  });
  if (!swapRes.ok) throw new Error(`Jupiter swap failed (HTTP ${swapRes.status})`);
  const { swapTransaction } = (await swapRes.json()) as { swapTransaction: string };

  const tx = VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
  tx.sign([wallet]);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await connection.confirmTransaction(signature, "confirmed");
  return signature;
}

async function main(): Promise<void> {
  const wallets = loadWallets();
  const state = loadState();
  const now = Date.now();

  for (const wallet of wallets) {
    const address = wallet.publicKey.toBase58();
    if (!state[address]) {
      state[address] = planWallet();
      console.log(`planned ${state[address].length} warm-up action(s) for ${address}`);
    }

    for (const action of state[address]) {
      if (action.done || action.dueTs > now) continue;
      try {
        if (action.type === "swap") {
          action.signature = await jupiterSwap(wallet, action.amount);
        } else {
          action.signature = await transfer(wallet, new PublicKey(action.to ?? randomAddress()), action.amount);
        }
        action.done = true;
        console.log(`  ${address}  ${action.type}  ok  ${action.signature}`);
      } catch (err) {
        console.log(`  ${address}  ${action.type}  failed: ${err instanceof Error ? err.message : err}`);
      }
      saveState(state);
    }
  }

  saveState(state);
  console.log(`\nWarm-up queue processed (resumable; state in ${STATE_PATH}).`);
}

main().catch((err) => {
  console.error("\nWarm-up failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
