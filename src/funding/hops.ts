import "dotenv/config";
import { Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { connection } from "../rpc/connection.ts";
import { loadWallets } from "../wallet/load.ts";
import { loadTreasury } from "./treasury.ts";
import { recordFundingEdge } from "../db/fundingEvents.ts";

// Base amount handed to each target wallet; the real amount is nudged ±8% and made non-round.
const TARGET_LAMPORTS = 560_000_000n;
const AMOUNT_JITTER = 0.08;
// Sent on top of the amount so the single-use hop can forward it and pay the transfer fee.
const HOP_BUFFER_LAMPORTS = 10_000n;

/** `target` ± up to 8%, plus a few lamports, so the amount is never a round number. */
function nonRoundAmount(target: bigint): bigint {
  const factor = 1 - AMOUNT_JITTER + Math.random() * AMOUNT_JITTER * 2;
  const jittered = BigInt(Math.round(Number(target) * factor));
  return jittered + BigInt(1 + Math.floor(Math.random() * 997));
}

async function send(from: Keypair, to: PublicKey, lamports: bigint): Promise<string> {
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: Number(lamports) }),
  );
  return sendAndConfirmTransaction(connection, tx, [from], { commitment: "confirmed" });
}

/**
 * Fund every target wallet through a fresh, single-use hop: treasury -> hop -> target in two
 * transactions, so no target is directly paid by the treasury and no hop is ever reused.
 * Every transfer is recorded as an edge in funding_events.
 */
async function main(): Promise<void> {
  const treasury = loadTreasury();
  const wallets = loadWallets();
  const arg = process.argv[2];
  const baseTarget = arg ? BigInt(Math.round(Number(arg) * 1_000_000_000)) : TARGET_LAMPORTS;

  console.log(`treasury: ${treasury.publicKey.toBase58()}`);
  console.log(`targets:  ${wallets.length} wallet(s), ~${Number(baseTarget) / 1e9} SOL each\n`);

  for (const wallet of wallets) {
    const target = wallet.publicKey;
    const hop = Keypair.generate();
    const amount = nonRoundAmount(baseTarget);
    const hopFunding = amount + HOP_BUFFER_LAMPORTS;

    const treasuryTx = await send(treasury, hop.publicKey, hopFunding);
    recordFundingEdge({
      source: treasury.publicKey.toBase58(),
      destination: hop.publicKey.toBase58(),
      lamports: hopFunding,
      signature: treasuryTx,
      hop: hop.publicKey.toBase58(),
    });

    const hopTx = await send(hop, target, amount);
    recordFundingEdge({
      source: hop.publicKey.toBase58(),
      destination: target.toBase58(),
      lamports: amount,
      signature: hopTx,
      hop: hop.publicKey.toBase58(),
    });

    console.log(`${target.toBase58()}  <- hop ${hop.publicKey.toBase58()}  amount ${amount} lamports`);
  }

  console.log(`\nDone. Funded ${wallets.length} wallet(s); edges recorded in funding_events.`);
}

main().catch((err) => {
  console.error("\nFunding failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
