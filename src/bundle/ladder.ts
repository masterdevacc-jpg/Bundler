import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { assembleBundle, type AssembleOpts } from "./assemble.ts";
import { buildTipIx, buildTx, sign } from "./tx.ts";
import { tipAccountQueue } from "./tip.ts";
import { jitter } from "./random.ts";
import { fetchTipFloorLamports } from "./tipfloor.ts";
import { planFor, sol } from "./plan.ts";
import { TOKEN_TOTAL_SUPPLY } from "../launchpads/pumpfun/constants.ts";

const MAX_BUYERS_PER_BUNDLE = 3;

export type LadderOpts = {
  block0Buyers: number;
  ladderBlocks: number;
  tipFloorPercentile: number;
  targetSupplyPct: number;
  supplyBandPct: number;
  walletsPerBlock: number;
  /** Blocks to place ladder buys in, in order (defaults to 1..ladderBlocks). */
  blockOrder?: number[];
};

export type LadderBundle = {
  block: number;
  label: string;
  txs: VersionedTransaction[];
  buyers: string[];
  tip: { account: string; lamports: bigint } | null;
};

export type LadderPlan = {
  bundles: LadderBundle[];
  tipFloorLamports: bigint;
  targetSupplyPct: number;
  supplyBandPct: number;
  achievedSupplyPct: number;
  withinBand: boolean;
};

/** A tip tx for one bundle: rotating tip account, tip floor ± 15%, paid by `payer`. */
async function buildTipTx(
  connection: Connection,
  payer: Keypair,
  baseLamports: bigint,
): Promise<{ tx: VersionedTransaction; account: PublicKey; lamports: number }> {
  const account = new PublicKey(tipAccountQueue()[0]);
  const lamports = jitter(Number(baseLamports), 0.15);
  const tx = await buildTx(connection, payer.publicKey, [buildTipIx(payer.publicKey, account, lamports)]);
  return { tx: sign(tx, [payer]), account, lamports };
}

/**
 * Split an assembled launch into a block-0 bundle (create + dev buy + up to `block0Buyers`) and
 * ladder bundles spread across blocks 1..`ladderBlocks` (≤3 buyers each). Each ladder bundle
 * carries its own tip at the configured percentile of the live Jito tip floor, and every buy tx
 * keeps its own fee payer. Overflow past the ladder blocks adds a second bundle to earlier blocks.
 */
export async function planLadder(opts: AssembleOpts, ladder: LadderOpts): Promise<LadderPlan> {
  const { connection, dev, buyers } = opts;
  const tipFloorLamports = await fetchTipFloorLamports(ladder.tipFloorPercentile);

  // Size the buyers so the launch reaches the target supply (percent of the 1e15 total supply).
  const targetTokens = (BigInt(Math.round(ladder.targetSupplyPct * 100)) * TOKEN_TOTAL_SUPPLY) / 10_000n;
  const assembled = await assembleBundle({ ...opts, includeTip: false, targetTokens });
  const createTx = assembled[0];
  const buyerTxs = assembled.slice(1);

  const block0Count = Math.min(ladder.block0Buyers, buyerTxs.length);
  const block0Txs = buyerTxs.slice(0, block0Count);
  const block0Buyers = buyers.slice(0, block0Count);
  const ladderBuyers = buyers.slice(block0Count);
  const ladderTxs = buyerTxs.slice(block0Count);

  const bundles: LadderBundle[] = [];

  const tip0 = await buildTipTx(connection, dev, tipFloorLamports);
  bundles.push({
    block: 0,
    label: "block 0: create + dev buy",
    txs: [createTx, ...block0Txs, tip0.tx],
    buyers: block0Buyers.map((buyer) => buyer.publicKey.toBase58()),
    tip: { account: tip0.account.toBase58(), lamports: BigInt(tip0.lamports) },
  });

  const blocks = Math.max(1, ladder.ladderBlocks);
  const blockOrder = ladder.blockOrder && ladder.blockOrder.length > 0
    ? ladder.blockOrder
    : Array.from({ length: blocks }, (_, i) => i + 1);
  const perBundle = Math.max(1, Math.min(ladder.walletsPerBlock, MAX_BUYERS_PER_BUNDLE));

  // Place ladder buys in the configured block order (round-robin if there are more wallets than blocks).
  const byBlock = new Map<number, { buyers: typeof ladderBuyers; txs: typeof ladderTxs }>();
  for (const block of blockOrder) byBlock.set(block, { buyers: [], txs: [] });
  ladderBuyers.forEach((buyer, i) => {
    const entry = byBlock.get(blockOrder[i % blockOrder.length]);
    if (!entry) return;
    entry.buyers.push(buyer);
    entry.txs.push(ladderTxs[i]);
  });

  for (const block of [...new Set(blockOrder)]) {
    const entry = byBlock.get(block);
    if (!entry) continue;
    for (let start = 0; start < entry.buyers.length; start += perBundle) {
      const groupBuyers = entry.buyers.slice(start, start + perBundle);
      const groupTxs = entry.txs.slice(start, start + groupBuyers.length);
      const tip = await buildTipTx(connection, groupBuyers[0], tipFloorLamports);
      bundles.push({
        block,
        label: `block ${block}: ${groupBuyers.length} buyer(s)`,
        txs: [...groupTxs, tip.tx],
        buyers: groupBuyers.map((buyer) => buyer.publicKey.toBase58()),
        tip: { account: tip.account.toBase58(), lamports: BigInt(tip.lamports) },
      });
    }
  }

  let totalTokens = 0n;
  for (const bundle of bundles) for (const tx of bundle.txs) totalTokens += planFor(tx, "").buyTokens;
  const achievedSupplyPct = Number((totalTokens * 10_000n) / TOKEN_TOTAL_SUPPLY) / 100;
  const withinBand = Math.abs(achievedSupplyPct - ladder.targetSupplyPct) <= ladder.supplyBandPct;

  return {
    bundles,
    tipFloorLamports,
    targetSupplyPct: ladder.targetSupplyPct,
    supplyBandPct: ladder.supplyBandPct,
    achievedSupplyPct,
    withinBand,
  };
}

/** The shadow ladder: print the plan bundle by bundle without sending anything. */
export function printLadder(plan: LadderPlan, percentile: number): bigint {
  console.log(`\n=== SHADOW LADDER (${plan.bundles.length} bundle(s)) ===`);
  console.log(`tip floor @${percentile}th percentile: ${sol(plan.tipFloorLamports)}`);

  let grandTotal = 0n;
  let block0Buys = 0n;
  let totalBuys = 0n;
  let totalTokens = 0n;

  plan.bundles.forEach((bundle, i) => {
    const plans = bundle.txs.map((tx, j) => planFor(tx, `tx ${j}`));
    const buys = plans.reduce((sum, p) => sum + p.buyLamports, 0n);
    const committed = plans.reduce(
      (sum, p) => sum + p.buyLamports + p.priorityFeeLamports + p.baseFeeLamports + (p.tip?.lamports ?? 0n),
      0n,
    );
    grandTotal += committed;
    totalBuys += buys;
    totalTokens += plans.reduce((sum, p) => sum + p.buyTokens, 0n);
    if (bundle.block === 0) block0Buys += buys;

    console.log(`\n[bundle ${i}] block ${bundle.block} — ${bundle.label}`);
    console.log(`  transactions: ${bundle.txs.length}`);
    console.log(`  buyers:       ${bundle.buyers.length > 0 ? bundle.buyers.join(", ") : "(none)"}`);
    console.log(`  buys:         ${sol(buys)}`);
    if (bundle.tip) console.log(`  tip:          ${sol(bundle.tip.lamports)} -> ${bundle.tip.account}`);
    console.log(`  committed:    ${sol(committed)}`);
  });

  const block0Share = totalBuys > 0n ? Number((block0Buys * 10_000n) / totalBuys) / 100 : 0;
  const low = plan.targetSupplyPct - plan.supplyBandPct;
  const high = plan.targetSupplyPct + plan.supplyBandPct;

  console.log(`\ntotal committed across ladder: ${sol(grandTotal)}`);
  console.log(`supply band: ${low}% .. ${high}%   target centre: ${plan.targetSupplyPct}%`);
  console.log(`projected supply: ${plan.achievedSupplyPct.toFixed(2)}%   ${plan.withinBand ? "WITHIN BAND" : "OUTSIDE BAND"}`);
  if (!plan.withinBand) {
    console.log("FAIL: projected fill is outside the supply band.");
  }
  console.log(`block-0 visible share: ${block0Share.toFixed(2)}%  (target: under 15%)`);

  return grandTotal;
}
