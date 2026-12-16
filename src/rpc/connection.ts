import "dotenv/config";
import { Connection } from "@solana/web3.js";

const FALLBACK_RPC = "https://api.mainnet-beta.solana.com";

export const RPC_URL = process.env.HELIUS_URL?.trim() || FALLBACK_RPC;

export const connection = new Connection(RPC_URL, "confirmed");
