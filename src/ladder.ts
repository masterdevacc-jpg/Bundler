import "dotenv/config";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { connection } from "./rpc/connection.ts";
import { loadWallets } from "./wallet/load.ts";
import { planLadder, printLadder } from "./bundle/ladder.ts";

type LaunchConfig = {
  mode: string;
  name: string;
  symbol: string;
  imagePath: string;
  buyerCount: number;
  devBuyLamports: number;
  devBuyPct?: number;
  lamportsPerBuyer: number;
  tipLamports: number;
  maxTotalSol: number;
  block0Buyers: number;
  ladderBlocks: number;
  walletsPerBlock: number;
  tipFloorPercentile: number;
  targetSupplyPct: number;
  supplyBandPct: number;
  ladderBlockOrder?: number[];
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

  const mint = Keypair.generate();
  console.log(`dev:    ${dev.publicKey.toBase58()}`);
  console.log(`mint:   ${mint.publicKey.toBase58()} (throwaway)`);
  console.log(`buyers: ${buyers.length}   mode: ${cfg.mode}   block0Buyers: ${cfg.block0Buyers}   ladderBlocks: ${cfg.ladderBlocks}   walletsPerBlock: ${cfg.walletsPerBlock}`);

  const plan = await planLadder(
    {
      connection,
      dev,
      mint,
      buyers,
      lamportsPerBuyer: BigInt(cfg.lamportsPerBuyer),
      devBuyLamports: BigInt(cfg.devBuyLamports),
      devBuyPct: cfg.devBuyPct,
      tipLamports: cfg.tipLamports,
      name: cfg.name,
      symbol: cfg.symbol,
      uri: cfg.metadataUri ?? "https://example.com/dry-run.json",
    },
    { block0Buyers: cfg.block0Buyers, ladderBlocks: cfg.ladderBlocks, tipFloorPercentile: cfg.tipFloorPercentile, targetSupplyPct: cfg.targetSupplyPct, supplyBandPct: cfg.supplyBandPct, walletsPerBlock: cfg.walletsPerBlock, blockOrder: cfg.ladderBlockOrder },
  );

  printLadder(plan, cfg.tipFloorPercentile);
  if (!plan.withinBand) {
    console.error("\nPreview FAILED: projected supply is outside the band. Nothing was sent.");
    process.exit(1);
  }
  console.log("\nShadow ladder preview only — nothing was sent.");
}

main().catch((err) => {
  console.error("\nLadder preview failed:");
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
