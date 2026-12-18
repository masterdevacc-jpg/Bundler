import "dotenv/config";
import { Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { connection } from "../rpc/connection.ts";
import { loadWallets } from "../wallet/load.ts";
import { loadTreasury } from "./treasury.ts";
import { recordFundingEdge } from "../db/fundingEvents.ts";

// Base amount handed to each target wallet; the real amount is nudged ±8% and made non-round.
const TARGET_LAMPORTS = 560_000_000n;
const AMOUNT_JITTER = 0.08;
// One signature's base fee, sent on top of the amount. The hop forwards `amount` and pays
// exactly this fee, draining to 0 (a sub-rent-exempt leftover makes the transfer fail).
const HOP_FEE_LAMPORTS = 5000n;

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

const TRANSIENT_SEND_ERROR = /may not be used to pay transaction fees|insufficient funds for rent/i;

/** A hop funded moments ago lags the simulation bank, so retry the forward a few times. */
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
    const hopFunding = amount + HOP_FEE_LAMPORTS;

    const treasuryTx = await send(treasury, hop.publicKey, hopFunding);
    recordFundingEdge({
      source: treasury.publicKey.toBase58(),
      destination: hop.publicKey.toBase58(),
      lamports: hopFunding,
      signature: treasuryTx,
      hop: hop.publicKey.toBase58(),
    });

    const hopTx = await sendRetrying(hop, target, amount);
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
