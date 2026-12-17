import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  VersionedTransaction,
} from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { connection, RPC_URL } from "../../rpc/connection.ts";
import { loadWallets } from "../../wallet/load.ts";
import { assembleBundle } from "../../bundle/assemble.ts";
import { discriminator } from "./discriminator.ts";
import { LAMPORTS_PER_SOL, PUMP_PROGRAM } from "./constants.ts";

const BASE_FEE_PER_SIGNATURE = 5000n;

const NAME = "Dry Run";
const SYMBOL = "DRY";
const URI = "https://example.com/dry-run.json";
const LAMPORTS_PER_BUYER = 500_000_000n;
const DEV_BUY_LAMPORTS = 100_000_000n;
const TIP_LAMPORTS = 5_000_000;
const TOKEN_AMOUNT_PER_BUYER = 10_000_000_000_000n;

type TxPlan = {
  label: string;
  payer: PublicKey;
  buyLamports: bigint;
  computeUnits: number;
  microLamports: bigint;
  priorityFeeLamports: bigint;
  baseFeeLamports: bigint;
  tip?: { account: PublicKey; lamports: bigint };
};

type SimTxResult = {
  err: unknown;
  logs: string[] | null;
  unitsConsumed?: number;
};

type SimResponse = {
  result?: {
    context?: { slot: number };
    value?: {
      summary: "succeeded" | { failed: { error: unknown; tx_signature: string | null } };
      transactionResults: SimTxResult[];
    };
  };
  error?: { code: number; message: string; data?: unknown };
};

const sol = (lamports: bigint) => `${(Number(lamports) / LAMPORTS_PER_SOL).toFixed(6)} SOL`;

const json = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);

/** Human-readable name for a compiled instruction, by program and discriminator. */
function instructionName(tx: VersionedTransaction, index: number): string {
  const ix = tx.message.compiledInstructions[index];
  if (!ix) return `unknown instruction #${index}`;
  const program = tx.message.staticAccountKeys[ix.programIdIndex];
  const data = Buffer.from(ix.data);

  if (program.equals(ComputeBudgetProgram.programId)) {
    if (data[0] === 2) return "ComputeBudget.setComputeUnitLimit";
    if (data[0] === 3) return "ComputeBudget.setComputeUnitPrice";
    return "ComputeBudget";
  }
  if (program.equals(SystemProgram.programId)) {
    return data.readUInt32LE(0) === 2 ? "System.transfer (tip)" : "System";
  }
  if (program.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) return "AssociatedToken.createIdempotent";
  if (program.equals(PUMP_PROGRAM)) {
    const disc = data.subarray(0, 8);
    if (disc.equals(discriminator("create"))) return "pump.create";
    if (disc.equals(discriminator("buy"))) return "pump.buy";
    return "pump.<unknown>";
  }
  return program.toBase58();
}

function planFor(tx: VersionedTransaction, label: string): TxPlan {
  const keys = tx.message.staticAccountKeys;
  let computeUnits = 0;
  let microLamports = 0n;
  let buyLamports = 0n;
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
      // buy data: disc(8) + amount(u64)@8 + max_sol_cost(u64)@16 + flag(1). Read the SOL cap back
      // out of the built tx so the plan reports what would actually be sent (intended * headroom).
      buyLamports += data.readBigUInt64LE(16);
    }
  }

  return {
    label,
    payer: keys[0],
    buyLamports,
    computeUnits,
    microLamports,
    priorityFeeLamports: (BigInt(computeUnits) * microLamports + 999_999n) / 1_000_000n,
    baseFeeLamports: BASE_FEE_PER_SIGNATURE * BigInt(tx.message.header.numRequiredSignatures),
    tip,
  };
}

async function printPlan(plans: TxPlan[]): Promise<void> {
  console.log(`\n=== BUNDLE PLAN (${plans.length} txs) ===`);
  console.log(`RPC: ${RPC_URL}`);

  const balances = await Promise.all(plans.map((p) => connection.getBalance(p.payer)));
  let total = 0n;

  plans.forEach((p, i) => {
    const committed = p.buyLamports + p.priorityFeeLamports + p.baseFeeLamports + (p.tip?.lamports ?? 0n);
    total += committed;

    console.log(`\n[tx ${i}] ${p.label}`);
    console.log(`  wallet:        ${p.payer.toBase58()}`);
    console.log(`  balance:       ${sol(BigInt(balances[i]))}`);
    if (p.buyLamports > 0n) console.log(`  buy (max):     ${sol(p.buyLamports)}`);
    console.log(`  compute units: ${p.computeUnits.toLocaleString()}`);
    console.log(`  priority fee:  ${p.microLamports.toLocaleString()} µlamports/CU = ${sol(p.priorityFeeLamports)}`);
    console.log(`  base fee:      ${sol(p.baseFeeLamports)}`);
    if (p.tip) {
      console.log(`  tip account:   ${p.tip.account.toBase58()}`);
      console.log(`  tip amount:    ${sol(p.tip.lamports)}`);
    }
    console.log(`  committed:     ${sol(committed)}`);
  });

  console.log(`\nTOTAL SOL COMMITTED: ${sol(total)}`);
  console.log("  (max buy spend + priority fees + base fees + tip; excludes rent for mint/curve/metadata/token accounts)");
}

/** Index of the top-level instruction that failed, from the error or else the logs. */
function failingInstructionIndex(err: unknown, logs: string[] | null): number | undefined {
  if (err && typeof err === "object" && "InstructionError" in err) {
    return (err as { InstructionError: [number, unknown] }).InstructionError[0];
  }
  if (!logs) return undefined;
  let index = -1;
  for (const line of logs) {
    if (/^Program \S+ invoke \[1\]$/.test(line)) index++;
    if (/^Program \S+ failed:/.test(line)) return index;
  }
  return undefined;
}

function printTxResult(tx: VersionedTransaction, plan: TxPlan, result: SimTxResult): void {
  console.log(`  status:         ${result.err ? "FAILED" : "ok"}`);
  if (result.unitsConsumed !== undefined) {
    console.log(`  units consumed: ${result.unitsConsumed.toLocaleString()} / ${plan.computeUnits.toLocaleString()}`);
  }
  if (result.err) {
    const failedIx = failingInstructionIndex(result.err, result.logs);
    if (failedIx !== undefined) console.log(`  failing ix:     #${failedIx} ${instructionName(tx, failedIx)}`);
    console.log(`  error:          ${json(result.err)}`);
  }
  console.log("  logs:");
  for (const line of result.logs ?? ["(none)"]) console.log(`    ${line}`);
}

/**
 * Fallback: simulate tx 0 on its own via the regular RPC. The buy and tip txs
 * can't be checked this way, since they depend on the mint created in tx 0.
 */
async function weakCheckTx0(tx: VersionedTransaction, plan: TxPlan): Promise<void> {
  console.log(`\n=== WEAK CHECK, tx 0 only (simulateTransaction @ ${RPC_URL}) ===`);
  console.log("Simulated alone with sigVerify=false, replaceRecentBlockhash=true.");
  console.log("Txs 1+ are NOT checked: they depend on state created by tx 0.");
  console.log(`\n--- [tx 0] ${plan.label} ---`);

  try {
    const { context, value } = await connection.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    });
    console.log(`  slot:           ${context.slot}`);
    printTxResult(tx, plan, { err: value.err, logs: value.logs, unitsConsumed: value.unitsConsumed });
  } catch (err) {
    console.log("  simulateTransaction request failed. Full error object:");
    console.log(err);
  }
}

/** Returns false if the simulation could not be run (request/method error), so the caller can fall back. */
async function simulateBundle(url: string, txs: VersionedTransaction[], plans: TxPlan[]): Promise<boolean> {
  console.log(`\n=== SIMULATION (simulateBundle @ ${url}) ===`);

  let response: SimResponse;
  try {
    response = await requestSimulateBundle(url, txs);
  } catch (err) {
    console.log("simulateBundle request failed. Full error object:");
    console.log(err);
    return false;
  }

  if (response.error || !response.result?.value) {
    console.log("simulateBundle returned an error. Full error object:");
    console.log(json(response.error ?? response));
    return false;
  }

  const { summary, transactionResults } = response.result.value;
  console.log(`slot:    ${response.result.context?.slot ?? "?"}`);
  console.log(`summary: ${summary === "succeeded" ? "succeeded" : "FAILED"}`);
  if (summary !== "succeeded") {
    console.log("Full error object:");
    console.log(json(summary.failed));
  }

  txs.forEach((tx, i) => {
    console.log(`\n--- [tx ${i}] ${plans[i].label} ---`);
    const result = transactionResults[i];
    if (result) printTxResult(tx, plans[i], result);
    else console.log("  not executed (bundle stopped before this tx)");
  });
  return true;
}

async function requestSimulateBundle(url: string, txs: VersionedTransaction[]): Promise<SimResponse> {
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "simulateBundle",
    params: [
      { encodedTransactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")) },
      {
        transactionEncoding: "base64",
        skipSigVerify: false,
        replaceRecentBlockhash: false,
        preExecutionAccountsConfigs: txs.map(() => null),
        postExecutionAccountsConfigs: txs.map(() => null),
      },
    ],
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });

  const text = await res.text();
  try {
    return JSON.parse(text) as SimResponse;
  } catch {
    return { error: { code: res.status, message: `non-JSON response (HTTP ${res.status})`, data: text } };
  }
}

async function main(): Promise<void> {
  const wallets = loadWallets();
  if (wallets.length < 2) throw new Error(`need at least 2 wallets (dev + 1 buyer), found ${wallets.length}`);

  const dev = wallets[0];
  const buyers = wallets.slice(1, 4);
  if (buyers.length < 3) {
    console.warn(`WARNING: wallets.json has ${wallets.length} wallets; using ${buyers.length} buyer(s) instead of 3.`);
  }

  const mint = Keypair.generate();
  console.log(`dev:  ${dev.publicKey.toBase58()}`);
  console.log(`mint: ${mint.publicKey.toBase58()} (throwaway)`);

  const txs = await assembleBundle({
    connection,
    dev,
    mint,
    buyers,
    lamportsPerBuyer: LAMPORTS_PER_BUYER,
    tokenAmountPerBuyer: TOKEN_AMOUNT_PER_BUYER,
    devBuyLamports: DEV_BUY_LAMPORTS,
    tipLamports: TIP_LAMPORTS,
    name: NAME,
    symbol: SYMBOL,
    uri: URI,
  });

  const plans = txs.map((tx, i) => {
    if (i === 0) return planFor(tx, "create + dev buy");
    if (i === txs.length - 1) return planFor(tx, "tip");
    return planFor(tx, `buyer ${i}`);
  });

  await printPlan(plans);

  const simUrl = process.env.JITO_SIM_URL?.trim();
  if (!simUrl) {
    console.log("\nJITO_SIM_URL is not set; skipping simulateBundle.");
    await weakCheckTx0(txs[0], plans[0]);
  } else if (!(await simulateBundle(simUrl, txs, plans))) {
    await weakCheckTx0(txs[0], plans[0]);
  }

  console.log("\nDry run complete. Nothing was sent.");
}

main().catch((err) => {
  console.error("\nDry run crashed. Full error object:");
  console.error(err);
  process.exit(1);
});

