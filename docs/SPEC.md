# What this is
A token launch bundler with an anti-detection layer. It creates a token and buys it from many wallets without the buys reading as one holder, without snipers getting in between, and without a visible bundle. Personal use first, product later. Non-dev owner: plain English for errors, no jargon dumps.

# The four targets, all configurable per profile
1. Achieved supply within 2% of target.
2. Bundle score 0% on Trench Radar and isitbundled by block 5.
3. Block-0 visible share under 15%.
4. Total cost under 4% of position.
When they conflict, report the conflict and ask. Never silently trade one off.

# Anti-detection mechanics
- Block 0 holds only the create plus at most block0Buyers buyers. Everything else goes in the ladder.
- Ladder: blocks 1-4, tip at the 95th percentile of the live Jito tip floor, every tx its own fee payer, all jittered.
- Funding: treasury to a single-use hop to the target. Never a shared funder. Non-round amounts, plus or minus 8%.
- Warm-up: 3-10 prior transactions per wallet spread over 4-14 days, first batch immediate.
- Tip accounts rotate every bundle. Tip amounts jitter 15%. Compute units and priority fees jitter per tx.
- Never more than 3 buyers in one bundle. Overflow into a second bundle for the same slot.
- The auditor must pass before any launch. Any funder feeding more than one target blocks it.

# Metadata
Every launch generates a unique name and its own assets/metadata.json before sending, so two launches never share a URI. The metadataUri config field stays as an override for tests.

# Agentic engine
Inputs: target supply, cost ceiling, live sniper volume, current score, remaining ladder depth.
Loop each slot: compute the gap to target, choose wallet count and size, raise the tip to outrank observed snipers, stop when all four targets are met.
Guards: hard spend cap, maximum slippage, abort after three consecutive misses.
It never sells. On completion it stops, prints the final numbers, and hands over.

# Exit engine
Staggered sells, random sizing, random intervals, never all at once. Presets. Per-wallet 50 and 100 buttons. Per-group 0.1, 0.5, 1, 5, MAX. A nuke that exits everything immediately.

# Detection simulator
Pulls our own launch, runs the checks Trench Radar and isitbundled use plus the funding graph, returns a score. Runs in staging and after every live launch.

# Product parity
Wallets: create, import, export, name, group, fund with history, link detection, reusable account wallets.
Launch: chain and pad picker, launch currencies, metadata, socials, supply and launch controls, pad-specific options, preview and confirm.
Live workspace: header with mcap, liquidity, price, supply, ATH, top-10 (red at 15%), holders, bonding curve, status. Chart with wallet markers and mcap ranges. Wallet tabs: My Wallets, Latest Trades, Holders, History, Analytics. Trader tags: Top holder, Bundle, Sniper, Exit, terminal of origin.
Analytics: volume by source and window, bubblemaps, holder distribution ring with Dev, Me, Pool, Burned, Outsiders, Unheld.
Wallet details: balance, PnL, performance, holdings, history, activity.
Market-making panel: token info, pool cards, locked supply, launch-plan card with per-step progress and pause/resume/cancel.
Automations: AutoBuy and AutoSell with counter trading, DCA, limit orders, mcap range, end conditions, whitelist, wallet choice, start delay, slippage, presets. Volume bot, cleanup, sniper nuke, instant trade, collaborate, fee claims, settings.

# Differentiators
Agentic mode, detection simulator, funding-graph health score, bundle-risk score in the header, cost estimator before commit, shadow-ladder preview.

# Chains and pads
Solana: pump.fun, Meteora DBC. EVM: Uniswap V4. Others later. Adapters behind one interface: prepare, compile, submit, confirm. Nothing outside src/chains imports a chain SDK.

# Storage and infra
Postgres for launches, wallets, funding events, scores, PnL. Wallet secrets encrypted at rest, master key in 1Password, decrypted only in the send path. Latitude AMS primary, FRA failover. Helius primary RPC, Triton standby. Telegram alerts on launch, failure and threshold breach.

# Method
When an account layout is wrong, never guess. Dump a real transaction, derive candidates, compare, add only exact matches. Discriminators are derived at runtime from sha256, never remembered. Read fees and fee recipients from chain, never hardcode.

# Milestones, in order. Do not start one until the previous passes.
4. Shadow ladder — two independent constraints, never traded against each other.
   - Supply accuracy (hard, numeric): `targetSupplyPct` + `supplyBandPct` (default 5, allowed 5-10), both in percentage POINTS. Accepted fill range is `[targetSupplyPct - supplyBandPct, targetSupplyPct + supplyBandPct]`, inclusive (target 65 with band 5 → 60 to 70). Derive the token amount from the curve; size per-wallet buys so the projected sum lands at the CENTRE of the band; the preview fails if the projected fill is outside. No tail/top-up buy unless the projection genuinely lands short; if one is needed, absorb it into the LAST ladder block, never a new block.
   - Detector output (qualitative, no fixed ceiling): no red anywhere; bundler and sniper must be LOW RELATIVE TO SUPPLY HELD (reading 7% while holding 65% passes; 40% while holding 65% fails). Achieved only via (a) a clean funding graph through single-use hops and (b) spreading buys across blocks 1-4 — never by reducing bundle size. If supply is inside band but the detector is red, re-place the blocks and re-run: the detector wins on placement, supply is corrected after, never instead.
   - Block placement: block0Buyers = 0 (block 0 is create + dev buy only); ladder buys spread blocks 1-4, max one wallet per block in the canary; block 1 carries no more than ~25% of ladder wallets; no two wallets in the same block share a funding parent; every wallet funded via its own single-use hop.
   - Canary mode ships before any full-size launch: smallest viable supply, 3 wallets, 0.15 SOL each, one per block; real launch, then read Trench Radar and isitbundled and record bundler %, snipers %, insiders %, top-holder concentration %. A fail is only useful if the failure mode is named. Log every run in docs/calibration.md.
   - Gate: actual supply within supplyBandPct (points) of target, and detector snipers 0% / bundler low relative to holding / nothing red — both on the same run.
5. Agentic engine — acceptance: supply within 2% autonomously on three consecutive launches.
5.5 Exit engine — acceptance: six-wallet exit spans more than one block, price moves under 25%.
5.7 Detection simulator — acceptance: scores a known-clean launch at 0% and the first test launch at its real bundle %.
6. UI shell — acceptance: every workspace screen renders live data from a real launch.
7. Uniswap V4 adapter — acceptance: a live launch on Ethereum.
8. Treasury pipeline — acceptance: funds 20 wallets through hops with zero shared funders.
