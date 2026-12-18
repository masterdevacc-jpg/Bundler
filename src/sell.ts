import "dotenv/config";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { connection } from "./rpc/connection.ts";
import { loadWallets } from "./wallet/load.ts";
import { buildSellIx } from "./launchpads/pumpfun/sell.ts";
import { bondingCurvePda } from "./launchpads/pumpfun/accounts.ts";
import { FEE_RECIPIENT, GLOBAL } from "./launchpads/pumpfun/constants.ts";
import { buildTx, sign } from "./bundle/tx.ts";

const LAMPORTS_PER_SOL = 1_000_000_000;

/** The coin creator, read from the bonding curve (pubkey at offset 49). Needed for creator_vault. */
async function readCreator(mint: PublicKey): Promise<PublicKey> {
  const info = await connection.getAccountInfo(bondingCurvePda(mint));
  if (!info) throw new Error(`bonding curve not found for mint ${mint.toBase58()}`);
  return new PublicKey(info.data.subarray(49, 81));
}

/** GLOBAL.fee_recipient (offset 41); falls back to the FEE_RECIPIENT constant if unreadable. */
async function readFeeRecipient(): Promise<PublicKey> {
  try {
    const info = await connection.getAccountInfo(GLOBAL);
    if (info && info.data.length >= 73) return new PublicKey(info.data.subarray(41, 73));
  } catch {
    // fall through to the constant
  }
  return FEE_RECIPIENT;
}

async function heldAmount(owner: PublicKey, mint: PublicKey): Promise<bigint> {
  try {
    const balance = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner));
    return BigInt(balance.value.amount);
  } catch {
    return 0n;
  }
}

/** Re-read the token balance until it reflects the sell (the RPC token balance can lag a moment). */
async function heldAmountAfter(owner: PublicKey, mint: PublicKey, before: bigint): Promise<bigint> {
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const current = await heldAmount(owner, mint);
    if (current < before) return current;
  }
  return heldAmount(owner, mint);
}

async function main(): Promise<void> {
  const mintArg = process.argv[2];
  const walletPath = process.argv[3] ?? "wallets.json";
  if (!mintArg) throw new Error("usage: npm run sell -- <mint> [walletFile]");
  const mint = new PublicKey(mintArg);

  const wallets = loadWallets(walletPath);
  const creator = await readCreator(mint);
  const feeRecipient = await readFeeRecipient();

  console.log(`mint:    ${mint.toBase58()}`);
  console.log(`creator: ${creator.toBase58()}`);
  console.log(`wallets: ${wallets.length} from ${walletPath}\n`);

  const holders: { wallet: Keypair; amount: bigint }[] = [];
  for (const wallet of wallets) {
    const amount = await heldAmount(wallet.publicKey, mint);
    if (amount > 0n) holders.push({ wallet, amount });
  }

  if (holders.length === 0) {
    console.log("No wallet holds this mint — nothing to sell.");
    return;
  }

  console.log(`=== SELL (${holders.length} wallet(s)) ===`);
  let totalProceeds = 0n;

  for (const { wallet, amount } of holders) {
    const before = BigInt(await connection.getBalance(wallet.publicKey));
    const ix = buildSellIx({ mint, seller: wallet.publicKey, creator, feeRecipient, tokenAmount: amount, minSolOutput: 0n });

    const tx = await buildTx(connection, wallet.publicKey, [ix]);
    sign(tx, [wallet]);
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await connection.confirmTransaction(signature, "confirmed");

    const after = BigInt(await connection.getBalance(wallet.publicKey));
    const proceeds = after - before;
    totalProceeds += proceeds;
    const left = await heldAmountAfter(wallet.publicKey, mint, amount);
    console.log(
      `  ${wallet.publicKey.toBase58()}  sold ${amount - left}/${amount} tokens  net ${Number(proceeds) / LAMPORTS_PER_SOL} SOL  ${signature}`,
    );
  }

  console.log(`\ntotal net proceeds: ${Number(totalProceeds) / LAMPORTS_PER_SOL} SOL`);
}

main().catch((err) => {
  console.error("\nSell failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
