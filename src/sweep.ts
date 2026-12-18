import "dotenv/config";
import { PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { connection } from "./rpc/connection.ts";
import { loadWallets } from "./wallet/load.ts";

const LAMPORTS_PER_SOL = 1_000_000_000;
const FEE_BUFFER_LAMPORTS = 50_000n; // 0.00005 SOL asked to be left for fees
const BASE_FEE_LAMPORTS = 5_000n; // one signature's base fee
const RENT_EXEMPT_MINIMUM = 890_880n; // for a 0-data system account

/**
 * Amount to send: full balance minus 0.00005 SOL. But a leftover of (0.00005 - fee) would be
 * sub-rent-exempt dust, which the runtime rejects (InsufficientFundsForRent), so in that case we
 * keep only the base fee and drain to exactly 0.
 */
function sweepAmount(balance: bigint): bigint {
  const leftover = FEE_BUFFER_LAMPORTS - BASE_FEE_LAMPORTS;
  const keep = leftover >= RENT_EXEMPT_MINIMUM ? FEE_BUFFER_LAMPORTS : BASE_FEE_LAMPORTS;
  return balance > keep ? balance - keep : 0n;
}

async function main(): Promise<void> {
  const walletPath = process.argv[2];
  const destArg = process.argv[3];
  if (!walletPath || !destArg) throw new Error("usage: npm run sweep -- <walletFile> <destination>");
  const destination = new PublicKey(destArg);

  const wallets = loadWallets(walletPath);
  console.log(`destination: ${destination.toBase58()}`);
  console.log(`wallets:     ${wallets.length} from ${walletPath}\n`);

  let total = 0n;
  let swept = 0;

  for (const wallet of wallets) {
    const balance = BigInt(await connection.getBalance(wallet.publicKey));
    const amount = sweepAmount(balance);
    if (amount <= 0n) {
      console.log(`  ${wallet.publicKey.toBase58()}  balance ${balance} — nothing to sweep`);
      continue;
    }

    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: destination, lamports: Number(amount) }),
    );
    try {
      const signature = await sendAndConfirmTransaction(connection, tx, [wallet], { commitment: "confirmed" });
      total += amount;
      swept++;
      console.log(`  ${wallet.publicKey.toBase58()}  swept ${Number(amount) / LAMPORTS_PER_SOL} SOL  ${signature}`);
    } catch (err) {
      const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
      console.log(`  ${wallet.publicKey.toBase58()}  FAILED: ${message}`);
    }
  }

  console.log(`\nswept ${swept} wallet(s), total ${Number(total) / LAMPORTS_PER_SOL} SOL -> ${destination.toBase58()}`);
}

main().catch((err) => {
  console.error("\nSweep failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
