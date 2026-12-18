import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { discriminator } from "../launchpads/pumpfun/discriminator.ts";
import { LAMPORTS_PER_SOL, PUMP_PROGRAM } from "../launchpads/pumpfun/constants.ts";

export const BASE_FEE_PER_SIGNATURE = 5000n;

export type TxPlan = {
  label: string;
  payer: PublicKey;
  buyLamports: bigint;
  buyTokens: bigint;
  computeUnits: number;
  microLamports: bigint;
  priorityFeeLamports: bigint;
  baseFeeLamports: bigint;
  tip?: { account: PublicKey; lamports: bigint };
};

export const sol = (lamports: bigint): string => `${(Number(lamports) / LAMPORTS_PER_SOL).toFixed(6)} SOL`;

/** SOL a single tx commits: max buy spend + priority + base fees + tip. */
export function committed(plan: TxPlan): bigint {
  return plan.buyLamports + plan.priorityFeeLamports + plan.baseFeeLamports + (plan.tip?.lamports ?? 0n);
}

export function totalCommitted(plans: TxPlan[]): bigint {
  return plans.reduce((total, plan) => total + committed(plan), 0n);
}

/** Read the budget, the tip, and the buy SOL cap straight out of a built tx. */
export function planFor(tx: VersionedTransaction, label: string): TxPlan {
  const keys = tx.message.staticAccountKeys;
  let computeUnits = 0;
  let microLamports = 0n;
  let buyLamports = 0n;
  let buyTokens = 0n;
  let tip: TxPlan["tip"];

  for (const ix of tx.message.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    const data = Buffer.from(ix.data);

    if (program.equals(ComputeBudgetProgram.programId)) {
      if (data[0] === 2) computeUnits = data.readUInt32LE(1);
      if (data[0] === 3) microLamports = data.readBigUInt64LE(1);
    } else if (program.equals(SystemProgram.programId) && data.readUInt32LE(0) === 2) {
      tip = { account: keys[ix.accountKeyIndexes[1]], lamports: data.readBigUInt64LE(4) };
    } else if (program.equals(PUMP_PROGRAM) && data.subarray(0, 8).equals(discriminator("buy"))) {
      // buy data: disc(8) + amount(u64)@8 + max_sol_cost(u64)@16 + flag(1). Read the cap back
      // out of the built tx so the plan reports what would actually be sent.
      buyTokens += data.readBigUInt64LE(8);
      buyLamports += data.readBigUInt64LE(16);
    } else if (program.equals(PUMP_PROGRAM) && data.subarray(0, 8).equals(discriminator("sell"))) {
      // sell data: disc(8) + amount(u64)@8 + min_sol_output(u64)@16.
      buyTokens += data.readBigUInt64LE(8);
    }
  }

  return {
    label,
    payer: keys[0],
    buyLamports,
    buyTokens,
    computeUnits,
    microLamports,
    priorityFeeLamports: (BigInt(computeUnits) * microLamports + 999_999n) / 1_000_000n,
    baseFeeLamports: BASE_FEE_PER_SIGNATURE * BigInt(tx.message.header.numRequiredSignatures),
    tip,
  };
}

export async function printPlan(plans: TxPlan[], connection: Connection): Promise<void> {
  console.log(`\n=== BUNDLE PLAN (${plans.length} txs) ===`);
  console.log(`RPC: ${connection.rpcEndpoint}`);

  const balances = await Promise.all(plans.map((plan) => connection.getBalance(plan.payer)));

  plans.forEach((plan, i) => {
    console.log(`\n[tx ${i}] ${plan.label}`);
    console.log(`  wallet:        ${plan.payer.toBase58()}`);
    console.log(`  balance:       ${sol(BigInt(balances[i]))}`);
    if (plan.buyLamports > 0n) console.log(`  buy (max):     ${sol(plan.buyLamports)}`);
    console.log(`  compute units: ${plan.computeUnits.toLocaleString()}`);
    console.log(`  priority fee:  ${plan.microLamports.toLocaleString()} µlamports/CU = ${sol(plan.priorityFeeLamports)}`);
    console.log(`  base fee:      ${sol(plan.baseFeeLamports)}`);
    if (plan.tip) {
      console.log(`  tip account:   ${plan.tip.account.toBase58()}`);
      console.log(`  tip amount:    ${sol(plan.tip.lamports)}`);
    }
    console.log(`  committed:     ${sol(committed(plan))}`);
  });

  console.log(`\nTOTAL SOL COMMITTED: ${sol(totalCommitted(plans))}`);
  console.log("  (max buy spend + priority fees + base fees + tip; excludes rent for mint/curve/metadata/token accounts)");
}
