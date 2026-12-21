import "dotenv/config";
import { pathToFileURL } from "node:url";
import { Connection, PublicKey, SystemProgram, VersionedTransactionResponse } from "@solana/web3.js";
import { connection } from "../rpc/connection.ts";
import { launchTargets } from "./targets.ts";

// How many recent signatures per wallet to walk.
const SIG_SCAN_LIMIT = 100;

// Inbound SOL below this is dust, not funding, and is ignored when picking a funding parent.
export const MIN_FUNDING_LAMPORTS = 1_000_000n; // 0.001 SOL

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function decodeBase58(value: string): Uint8Array {
  let n = 0n;
  for (const char of value) {
    const index = B58_ALPHABET.indexOf(char);
    if (index < 0) throw new Error(`invalid base58 character "${char}"`);
    n = n * 58n + BigInt(index);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const char of value) {
    if (char !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export type InboundEdge = { target: string; funder: string; lamports: bigint; signature: string };

export type AuditReport = {
  targets: string[];
  edges: InboundEdge[];
  funders: { funder: string; targets: string[]; lamports: bigint }[];
  offenders: { funder: string; targets: string[] }[];
  score: number;
  ok: boolean;
};

/** System-program `Transfer`s of SOL into `target` within one transaction (top-level + inner). */
function inboundTransfers(tx: VersionedTransactionResponse, keys: PublicKey[], target: PublicKey): { funder: string; lamports: bigint }[] {
  const out: { funder: string; lamports: bigint }[] = [];
  const inspect = (programIdIndex: number, data: Uint8Array, indexes: number[]) => {
    if (!keys[programIdIndex]?.equals(SystemProgram.programId)) return;
    const buf = Buffer.from(data);
    if (buf.length < 12 || buf.readUInt32LE(0) !== 2) return; // 2 = Transfer
    const to = keys[indexes[1]];
    if (to?.equals(target)) out.push({ funder: keys[indexes[0]].toBase58(), lamports: buf.readBigUInt64LE(4) });
  };
  for (const ix of tx.transaction.message.compiledInstructions) inspect(ix.programIdIndex, ix.data, ix.accountKeyIndexes);
  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const ix of group.instructions) inspect(ix.programIdIndex, decodeBase58(ix.data), ix.accounts);
  }
  return out;
}

/** Every inbound SOL transfer to `target`, one hop back to whoever sent it. */
async function scanInbound(conn: Connection, target: PublicKey): Promise<InboundEdge[]> {
  const edges: InboundEdge[] = [];
  const signatures = await conn.getSignaturesForAddress(target, { limit: SIG_SCAN_LIMIT });
  for (const { signature, err } of signatures) {
    if (err) continue;
    const tx = await conn.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!tx) continue;
    const accountKeys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
    const keys = [
      ...accountKeys.staticAccountKeys,
      ...(accountKeys.accountKeysFromLookups?.writable ?? []),
      ...(accountKeys.accountKeysFromLookups?.readonly ?? []),
    ];
    for (const { funder, lamports } of inboundTransfers(tx, keys, target)) {
      edges.push({ target: target.toBase58(), funder, lamports, signature });
    }
  }
  return edges;
}

/**
 * Walk each wallet's inbound transfers one hop, group them by funder, and count how many
 * target wallets share a funder. `score` is the number of extra targets each offending
 * funder feeds; `ok` is false the moment any funder feeds more than one target.
 */
export async function auditWallets(targets: PublicKey[], conn: Connection = connection): Promise<AuditReport> {
  const edges: InboundEdge[] = [];
  for (const target of targets) edges.push(...(await scanInbound(conn, target)));

  // Funding parent = a target's single LARGEST inbound transfer. Anything below the dust floor is
  // ignored, so 1-lamport dust can never become a shared parent; the >1-target rule is unchanged.
  const byParent = new Map<string, { targets: string[]; lamports: bigint }>();
  for (const target of targets.map((t) => t.toBase58())) {
    const meaningful = edges.filter((edge) => edge.target === target && edge.lamports >= MIN_FUNDING_LAMPORTS);
    if (meaningful.length === 0) continue;
    const largest = meaningful.reduce((best, edge) => (edge.lamports > best.lamports ? edge : best));
    const entry = byParent.get(largest.funder) ?? { targets: [], lamports: 0n };
    entry.targets.push(target);
    entry.lamports += largest.lamports;
    byParent.set(largest.funder, entry);
  }

  const funders = [...byParent.entries()].map(([funder, value]) => ({ funder, targets: value.targets, lamports: value.lamports }));
  const offenders = funders.filter((funder) => funder.targets.length > 1).map((f) => ({ funder: f.funder, targets: f.targets }));
  const score = offenders.reduce((sum, f) => sum + (f.targets.length - 1), 0);
  return { targets: targets.map((t) => t.toBase58()), edges, funders, offenders, score, ok: offenders.length === 0 };
}

export function printAudit(report: AuditReport): void {
  const dust = report.edges.filter((edge) => edge.lamports < MIN_FUNDING_LAMPORTS);
  console.log(`\n=== FUNDING AUDIT: ${report.targets.length} target wallet(s) ===`);
  console.log(`funding parent = largest inbound transfer; below ${MIN_FUNDING_LAMPORTS} lamports is dust, ignored\n`);
  for (const target of report.targets) {
    console.log(target);
    const inbound = report.edges.filter((edge) => edge.target === target);
    if (inbound.length === 0) console.log("  (no inbound SOL transfers)");
    for (const edge of inbound) {
      const ignored = edge.lamports < MIN_FUNDING_LAMPORTS ? "  (dust, ignored)" : "";
      console.log(`  <- ${edge.funder}  ${edge.lamports} lamports${ignored}`);
    }
  }
  console.log(`\nfunding parents (${report.funders.length}):`);
  for (const funder of report.funders) {
    console.log(`  ${funder.funder}  ->  ${funder.targets.length} target(s)`);
  }
  console.log(`\nignored dust transfers: ${dust.length}`);
  console.log(`score: ${report.score}    result: ${report.ok ? "PASS" : "FAIL"}`);
  if (!report.ok) {
    console.log("\nOFFENDING EDGES — a funder feeds more than one target:");
    for (const offender of report.offenders) console.log(`  ${offender.funder}  ->  ${offender.targets.join(", ")}`);
    console.log("\nRefusing to launch: no funder may feed more than one target.");
  }
}

async function main(): Promise<void> {
  const report = await auditWallets(launchTargets());
  printAudit(report);
  if (!report.ok) process.exitCode = 1;
}

// Only run the CLI when this file is executed directly — importing it (e.g. from launch.ts)
// must not trigger an audit.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("\nAudit failed:");
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
