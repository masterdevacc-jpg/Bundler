# Calibration log

One row per run. A fail is only useful if the failure mode is named — record what changed.

| date | mint | mode | block0Buyers | walletsPerBlock | targetSupplyPct | actualSupplyPct | detector bundler % | detector snipers % | detector insiders % | top-holder concentration % | verdict | what changed since last run |
| ---- | ---- | ---- | ------------ | --------------- | --------------- | --------------- | ------------------ | ------------------ | ------------------- | -------------------------- | ------- | --------------------------- |
| 2026-12-18 | FAbYdYNxKLeXToM1Ai9pvJuED9zokMCg1ZFHnfGkABTf | canary | 0 | 1 | 6 | 2.75 (partial) | unavailable | unavailable | unavailable | unavailable | FAIL | baseline (first canary): block 0 = create + dev buy, one wallet each in blocks 1, 3, 4, each funded by its own hop. Launch process terminated after block 1 (blocks 3 and 4 never sent) — placement rule not exercised end-to-end. |
| 2026-12-18 | 4VUrJKdwNNjZWMggmEum1CDTnHD9e3EWLDPZHFKuiV6r | canary | 0 | 1 | 6 | 6.00 | unavailable | unavailable | unavailable | unavailable (our own holding 6.00%) | supply PASS, detector unverifiable | full ladder ran: blocks 0 (create + dev buy), 1, 3, 4 (one wallet each, block 2 empty), all four funded through their own single-use hops. Fix vs last run: launch run detached so the slot-wait loop was not killed; funding graph clean (20 funders, each feeding 1 target). Actual supply landed dead centre at 6.00%. Detector columns still unavailable (trench.bot / isitbundled time out from this host). |
