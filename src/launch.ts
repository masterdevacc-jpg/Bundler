import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { connection } from "./rpc/connection.ts";
import { loadWallets } from "./wallet/load.ts";
import { assembleBundle } from "./bundle/assemble.ts";
import { planFor, printPlan, totalCommitted, sol } from "./bundle/plan.ts";
import { submitBundle, waitForBundle } from "./bundle/submit.ts";
import { uploadMetadata } from "./metadata.ts";
import { auditWallets, printAudit } from "./funding/auditor.ts";
import { launchTargets } from "./funding/targets.ts";

const LAMPORTS_PER_SOL = 1_000_000_000;

type LaunchConfig = {
  name: string;
  symbol: string;
  imagePath: string;
  buyerCount: number;
  devBuyLamports: number;
  lamportsPerBuyer: number;
  tipLamports: number;
  maxTotalSol: number;
  description?: string;
  metadataUri?: string;
};

function loadConfig(path = "config/launch.json"): LaunchConfig {
  return JSON.parse(readFileSync(path, "utf8")) as LaunchConfig;
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const wallets = loadWallets();

  const dev = wallets[0];
  if (!dev) throw new Error("wallets.json has no dev wallet");

  const buyers = wallets.slice(1, 1 + cfg.buyerCount);
  if (buyers.length < cfg.buyerCount) {
    throw new Error(`need ${cfg.buyerCount} buyer wallets, found ${buyers.length}`);
  }

  const mint = Keypair.generate();
  console.log(`dev:    ${dev.publicKey.toBase58()}`);
  console.log(`mint:   ${mint.publicKey.toBase58()} (throwaway)`);
  console.log(`buyers: ${buyers.length}`);

  console.log("\n=== METADATA ===");
  const metadataUri =
    cfg.metadataUri ??
    (await uploadMetadata({
      name: cfg.name,
      symbol: cfg.symbol,
      description: cfg.description ?? cfg.name,
      imagePath: cfg.imagePath,
    }));
  console.log(`metadataUri: ${metadataUri}${cfg.metadataUri ? " (from config)" : ""}`);

  const txs = await assembleBundle({
    connection,
    dev,
    mint,
    buyers,
    lamportsPerBuyer: BigInt(cfg.lamportsPerBuyer),
    devBuyLamports: BigInt(cfg.devBuyLamports),
    tipLamports: cfg.tipLamports,
    name: cfg.name,
    symbol: cfg.symbol,
    uri: metadataUri,
  });

  const plans = txs.map((tx, i) => {
    if (i === 0) return planFor(tx, "create + dev buy");
    if (i === txs.length - 1) return planFor(tx, "tip");
    return planFor(tx, `buyer ${i}`);
  });
  await printPlan(plans, connection);

  const total = totalCommitted(plans);
  const maxTotalLamports = BigInt(Math.round(cfg.maxTotalSol * LAMPORTS_PER_SOL));
  console.log(`\nmaxTotalSol: ${cfg.maxTotalSol} SOL (${maxTotalLamports} lamports)`);
  if (total > maxTotalLamports) {
    throw new Error(`aborting: total committed ${sol(total)} exceeds maxTotalSol ${cfg.maxTotalSol} SOL`);
  }

  console.log("\n=== PREFLIGHT: funding audit ===");
  const audit = await auditWallets(launchTargets());
  printAudit(audit);
  if (!audit.ok) {
    throw new Error("preflight failed: a funder feeds more than one target wallet");
  }

  console.log("\n=== SUBMIT ===");
  const { bundleId, endpoint } = await submitBundle(txs);
  console.log(`sent bundle ${bundleId} via ${endpoint}`);

  const landed = await waitForBundle(bundleId);
  console.log(`bundle ${landed ? "landed" : "did NOT land"} (${bundleId})`);

  console.log("\n=== BALANCES ===");
  for (const wallet of [dev, ...buyers]) {
    const balance = await connection.getBalance(wallet.publicKey);
    console.log(`  ${wallet.publicKey.toBase58()}  ${sol(BigInt(balance))}`);
  }

  console.log(`\nmint: ${mint.publicKey.toBase58()}`);
}

main().catch((err) => {
  console.error("\nLaunch aborted:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
