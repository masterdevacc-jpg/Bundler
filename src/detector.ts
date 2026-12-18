import "dotenv/config";

const TRENCH_RADAR_URL = "https://trench.bot/api/bundle";
const ISITBUNDLED_URL = "https://api.isitbundled.com/check";

export type DetectorReading = {
  bundlerPct: number | null;
  snipersPct: number | null;
  insidersPct: number | null;
  topHolderPct: number | null;
  source: string;
  note: string;
};

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Read Trench Radar and isitbundled for a mint. These are external services; when they are not
 * reachable the reading is returned as nulls with a note, and the canary records it as unavailable
 * rather than inventing numbers.
 */
export async function readDetector(mint: string): Promise<DetectorReading> {
  try {
    const trench = (await getJson(`${TRENCH_RADAR_URL}?mint=${mint}`)) as Record<string, unknown>;
    const isit = (await getJson(`${ISITBUNDLED_URL}?mint=${mint}`)) as Record<string, unknown>;
    const num = (value: unknown): number | null => (typeof value === "number" ? value : null);
    return {
      bundlerPct: num(trench.bundlerPercentage ?? trench.bundler_pct),
      snipersPct: num(trench.sniperPercentage ?? trench.snipers_pct),
      insidersPct: num(trench.insiderPercentage ?? trench.insiders_pct),
      topHolderPct: num(isit.topHolderConcentration ?? isit.top_holder_pct),
      source: "trench.bot + isitbundled",
      note: "live reading",
    };
  } catch (err) {
    return {
      bundlerPct: null,
      snipersPct: null,
      insidersPct: null,
      topHolderPct: null,
      source: "trench.bot + isitbundled",
      note: `unavailable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
