import "dotenv/config";
import { Keypair } from "@solana/web3.js";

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

/** A secret key given either as a JSON byte array ("[1,2,…]") or as base58. */
export function parseSecret(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) return Uint8Array.from(JSON.parse(trimmed) as number[]);
  return decodeBase58(trimmed);
}

/** Load the treasury keypair from TREASURY_SECRET in .env (JSON byte array or base58). */
export function loadTreasury(): Keypair {
  const raw = process.env.TREASURY_SECRET?.trim();
  if (!raw) throw new Error("TREASURY_SECRET is not set in .env (expected a JSON byte array or base58 secret key)");
  return Keypair.fromSecretKey(parseSecret(raw));
}
