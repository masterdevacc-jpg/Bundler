import type { VersionedTransaction } from "@solana/web3.js";
import type { SubmitResult } from "./types.ts";

const ENDPOINTS = [
  "https://amsterdam.mainnet.block-engine.jito.wtf",
  "https://frankfurt.mainnet.block-engine.jito.wtf",
  "https://ny.mainnet.block-engine.jito.wtf",
  "https://tokyo.mainnet.block-engine.jito.wtf",
];

const MAX_TXS = 5;

export async function submitBundle(
  txs: VersionedTransaction[],
  timeoutMs = 4000,
): Promise<SubmitResult> {
  if (txs.length > MAX_TXS) throw new Error(`bundle max ${MAX_TXS} txs, got ${txs.length}`);
  if (txs.length === 0) throw new Error("empty bundle");

  const encoded = txs.map((tx) => Buffer.from(tx.serialize()).toString("base64"));
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "sendBundle",
    // sendBundle defaults to base58; declare base64 explicitly.
    params: [encoded, { encoding: "base64" }],
  });

  const attempts = ENDPOINTS.map(async (endpoint): Promise<SubmitResult> => {
    const res = await fetch(`${endpoint}/api/v1/bundles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await res.text();
    let json: { result?: string; error?: { message?: string } };
    try {
      json = JSON.parse(text) as { result?: string; error?: { message?: string } };
    } catch {
      throw new Error(`${endpoint}: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    if (!res.ok || !json.result) {
      throw new Error(`${endpoint}: ${json.error?.message ?? `HTTP ${res.status} ${text.slice(0, 200)}`}`);
    }
    return { bundleId: json.result, endpoint };
  });

  return Promise.any(attempts).catch((err: unknown) => {
    const errors = err instanceof AggregateError ? err.errors : [err];
    const detail = errors.map((e) => `  - ${e instanceof Error ? e.message : String(e)}`).join("\n");
    throw new Error(`all Jito endpoints rejected the bundle:\n${detail}`);
  });
}

export async function waitForBundle(bundleId: string, timeoutMs = 30000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "getBundleStatuses",
    params: [[bundleId]],
  });

  while (Date.now() < deadline) {
    for (const endpoint of ENDPOINTS) {
      try {
        const res = await fetch(`${endpoint}/api/v1/bundles`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(3000),
        });
        const json = (await res.json()) as {
          result?: { value?: { confirmation_status?: string }[] };
        };
        const status = json.result?.value?.[0]?.confirmation_status;
        if (status === "confirmed" || status === "finalized") return true;
      } catch {
        // next endpoint
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
