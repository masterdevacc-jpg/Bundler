const TIP_FLOOR_URL = "https://bundles.jito.wtf/api/v1/bundles/tip_floor";

type TipFloorEntry = {
  landed_tips_25th_percentile: number;
  landed_tips_50th_percentile: number;
  landed_tips_75th_percentile: number;
  landed_tips_95th_percentile: number;
  landed_tips_99th_percentile: number;
};

/**
 * Live Jito tip floor at the given percentile, in lamports. Falls back to 0.0001 SOL when the
 * floor is unavailable, so a launch never fails just because the stats endpoint is down.
 */
export async function fetchTipFloorLamports(percentile = 95): Promise<bigint> {
  try {
    const res = await fetch(TIP_FLOOR_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = (await res.json()) as TipFloorEntry[];
    const latest = rows[rows.length - 1];
    const key = `landed_tips_${percentile}th_percentile` as keyof TipFloorEntry;
    const sol = latest[key] ?? latest.landed_tips_95th_percentile;
    return BigInt(Math.ceil(sol * 1_000_000_000));
  } catch {
    return 100_000n;
  }
}
