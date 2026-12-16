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
    params: [encoded],
  });

  const attempts = ENDPOINTS.map(async (endpoint): Promise<SubmitResult> => {
    const res = await fetch(`${endpoint}/api/v1/bundles`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json()) as { result?: string; error?: { message: string } };
    if (!res.ok || !json.result) {
      throw new Error(`${endpoint}: ${json.error?.message ?? res.status}`);
    }
    return { bundleId: json.result, endpoint };
  });

  return Promise.any(attempts);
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
