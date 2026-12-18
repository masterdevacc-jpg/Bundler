import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Persistence for the funding graph. Every transfer we make while funding wallets is
 * recorded as an edge in the `funding_events` table (SQLite via the built-in node:sqlite,
 * so no extra dependency).
 */
const DB_PATH = process.env.FUNDING_DB?.trim() || "state/funding.db";

let db: DatabaseSync | undefined;

function open(): DatabaseSync {
  if (db) return db;
  mkdirSync(dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS funding_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ts          INTEGER NOT NULL,
      source      TEXT NOT NULL,
      destination TEXT NOT NULL,
      lamports    TEXT NOT NULL,
      signature   TEXT,
      hop         TEXT
    );
  `);
  return db;
}

export type FundingEdge = {
  ts?: number;
  source: string;
  destination: string;
  lamports: bigint;
  signature?: string;
  hop?: string;
};

/** Append one funding edge (a single on-chain SOL transfer we made). */
export function recordFundingEdge(edge: FundingEdge): void {
  open()
    .prepare("INSERT INTO funding_events (ts, source, destination, lamports, signature, hop) VALUES (?, ?, ?, ?, ?, ?)")
    .run(edge.ts ?? Date.now(), edge.source, edge.destination, edge.lamports.toString(), edge.signature ?? null, edge.hop ?? null);
}

export type FundingEvent = {
  id: number;
  ts: number;
  source: string;
  destination: string;
  lamports: bigint;
  signature: string | null;
  hop: string | null;
};

export function allFundingEdges(): FundingEvent[] {
  const rows = open()
    .prepare("SELECT id, ts, source, destination, lamports, signature, hop FROM funding_events ORDER BY id")
    .all() as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id),
    ts: Number(row.ts),
    source: String(row.source),
    destination: String(row.destination),
    lamports: BigInt(String(row.lamports)),
    signature: row.signature === null ? null : String(row.signature),
    hop: row.hop === null ? null : String(row.hop),
  }));
}
