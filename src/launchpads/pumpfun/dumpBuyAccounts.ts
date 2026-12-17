/**
 * Throwaway: find a recent real pump.fun `buy` and dump its account list in order,
 * so buy.ts can be matched against what the live program actually receives.
 */
import { PublicKey, VersionedTransactionResponse } from "@solana/web3.js";
import { connection, RPC_URL } from "../../rpc/connection.ts";
import { discriminator } from "./discriminator.ts";
import { EVENT_AUTHORITY, FEE_RECIPIENT, GLOBAL, PUMP_PROGRAM } from "./constants.ts";

const SIGNATURE_LIMIT = 100;
const BUY_LOG = "Program log: Instruction: Buy";
const BUY_DISC = discriminator("buy");

const KNOWN: Record<string, string> = {
  [PUMP_PROGRAM.toBase58()]: "pump program",
  [GLOBAL.toBase58()]: "GLOBAL",
  [FEE_RECIPIENT.toBase58()]: "FEE_RECIPIENT (ours)",
  [EVENT_AUTHORITY.toBase58()]: "EVENT_AUTHORITY",
  "11111111111111111111111111111111": "System program",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "Token program",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022 program",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token program",
};

type FoundBuy = {
  location: string;
  accountIndexes: number[];
  dataLength: number;
  data: Buffer;
};

/** Locate a pump `buy` instruction (top-level or CPI) by program id + exact discriminator. */
function findBuyInstruction(tx: VersionedTransactionResponse, keys: PublicKey[]): FoundBuy | undefined {
  const isBuy = (programIdIndex: number, data: Uint8Array) =>
    keys[programIdIndex]?.equals(PUMP_PROGRAM) && Buffer.from(data).subarray(0, 8).equals(BUY_DISC);

  const top = tx.transaction.message.compiledInstructions;
  for (let i = 0; i < top.length; i++) {
    const ix = top[i];
    if (isBuy(ix.programIdIndex, ix.data)) {
      return { location: `top-level ix #${i}`, accountIndexes: ix.accountKeyIndexes, dataLength: ix.data.length, data: Buffer.from(ix.data) };
    }
  }

  for (const group of tx.meta?.innerInstructions ?? []) {
    for (let j = 0; j < group.instructions.length; j++) {
      const ix = group.instructions[j];
      const bytes = decodeBase58(ix.data); // inner instruction data is base58-encoded
      if (isBuy(ix.programIdIndex, bytes)) {
        return {
          location: `inner ix (CPI) under top-level #${group.index}, position ${j}`,
          accountIndexes: ix.accounts,
          dataLength: bytes.length,
          data: Buffer.from(bytes),
        };
      }
    }
  }
  return undefined;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function decodeBase58(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const v = B58.indexOf(c);
    if (v < 0) throw new Error(`invalid base58 char "${c}"`);
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

async function main(): Promise<void> {
  console.log(`RPC: ${RPC_URL}`);
  console.log(`Fetching last ${SIGNATURE_LIMIT} signatures for ${PUMP_PROGRAM.toBase58()}...`);

  const sigs = await connection.getSignaturesForAddress(PUMP_PROGRAM, { limit: SIGNATURE_LIMIT });
  console.log(`Got ${sigs.length} signatures.\n`);

  for (const [n, { signature, err }] of sigs.entries()) {
    if (err) {
      console.log(`[${n}] ${signature}  skipped (failed tx)`);
      continue;
    }

    let tx: VersionedTransactionResponse | null;
    try {
      tx = await connection.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    } catch (fetchErr) {
      const message = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      console.log(`[${n}] ${signature}  skipped (${message})`);
      continue;
    }
    if (!tx) {
      console.log(`[${n}] ${signature}  skipped (not returned by RPC)`);
      continue;
    }

    const logs = tx.meta?.logMessages ?? [];
    if (!logs.includes(BUY_LOG)) {
      console.log(`[${n}] ${signature}  no "Instruction: Buy" log`);
      continue;
    }

    const message = tx.transaction.message;
    const accountKeys = message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
    const keys = [...accountKeys.staticAccountKeys, ...(accountKeys.accountKeysFromLookups?.writable ?? []), ...(accountKeys.accountKeysFromLookups?.readonly ?? [])];

    const found = findBuyInstruction(tx, keys);
    if (!found) {
      console.log(`[${n}] ${signature}  "Buy" log present but no pump buy discriminator match (other program?)`);
      continue;
    }

    console.log(`[${n}] ${signature}  MATCH\n`);
    console.log(`=== pump.fun buy: ${found.accountIndexes.length} accounts (${found.location}, data ${found.dataLength} bytes) ===`);
    console.log(`data (${found.data.length}B): ${found.data.toString("hex")}  trailing byte: 0x${found.data[found.data.length - 1].toString(16).padStart(2, "0")}`);
    console.log("idx  signer  writable  pubkey                                         note");

    found.accountIndexes.forEach((keyIndex, i) => {
      const key = keys[keyIndex];
      const signer = message.isAccountSigner(keyIndex) ? "yes" : "no";
      const writable = message.isAccountWritable(keyIndex) ? "yes" : "no";
      const fromLut = keyIndex >= accountKeys.staticAccountKeys.length ? "[LUT] " : "";
      const note = KNOWN[key.toBase58()] ?? "";
      console.log(`${String(i).padStart(3)}  ${signer.padEnd(6)}  ${writable.padEnd(8)}  ${key.toBase58().padEnd(45)}  ${fromLut}${note}`);
    });

    console.log(`\nsignature: ${signature}`);
    console.log("note: signer/writable are transaction-level flags (Solana doesn't store them per instruction).");
    return;
  }

  console.log(`\nNo pump.fun buy found in the last ${SIGNATURE_LIMIT} signatures. Run again or raise SIGNATURE_LIMIT.`);
}

main().catch((err) => {
  console.error("\ndumpBuyAccounts crashed. Full error object:");
  console.error(err);
  process.exit(1);
});
