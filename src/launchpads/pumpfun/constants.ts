import { PublicKey } from "@solana/web3.js";

export const PUMP_PROGRAM = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const GLOBAL = new PublicKey("4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf");
// Primary `fee_recipient` read from the GLOBAL account (offset 41). The program checks this
// against GLOBAL's approved list, which changes over time; re-read GLOBAL if buys hit NotAuthorized.
export const FEE_RECIPIENT = new PublicKey("2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp");
export const EVENT_AUTHORITY = new PublicKey("Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1");
export const MPL_TOKEN_METADATA = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
export const FEE_PROGRAM = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
// The Mayhem program. Mayhem-mode coins derive `bonding-curve-v2` under it; normal
// coins (ours) derive the same seed under PUMP_PROGRAM.
export const MAYHEM_PROGRAM = new PublicKey("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e");
// The 8 buyback fee recipients (shared by the bonding-curve and AMM programs). `buy`/`sell`
// must append exactly one of these, writable, as the final account. Source: docs/FEE_RECIPIENTS.md.
export const BUYBACK_FEE_RECIPIENTS = [
  "5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD",
  "9M4giFFMxmFGXtc3feFzRai56WbBqehoSeRE5GK7gf7",
  "GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL",
  "3BpXnfJaUTiwXnJNe7Ej1rcbzqTTQUvLShZaWazebsVR",
  "5cjcW9wExnJJiqgLjq7DEG75Pm6JBgE1hNv4B2vHXUW6",
  "EHAAiTxcdDwQ3U4bU6YcMsQGaekdzLS3B5SmYo46kJtL",
  "5eHhjP8JaYkz83CWwvGU2uMUXefd3AazWGx4gpcuEEYD",
  "A7hAgCzFw14fejgCp387JUJRMNyz4j89JKnhtKU8piqW",
].map((address) => new PublicKey(address));
export const RENT = new PublicKey("SysvarRent111111111111111111111111111111111");

// Fixed total token supply of a fresh pump.fun coin (the bonding curve's `token_total_supply`).
export const TOKEN_TOTAL_SUPPLY = 1_000_000_000_000_000n;

export const LAMPORTS_PER_SOL = 1_000_000_000;
