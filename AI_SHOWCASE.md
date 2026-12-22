# AI Showcase

> Draft, updated as the project is built. Entry for the "Best AI-Powered Workflow Story" bonus prize of the Cloud9 x JetBrains: Sky's The Limit Hackathon 2026.

## Tools

| Tool | Role in OpHunter |
|---|---|
| PyCharm (JetBrains IDE) | Main IDE. To be confirmed once the JetBrains licenses are active. |
| JetBrains Air | Agentic tasks. Which agent runs in Air (Junie or another) is still to be decided. |
| Junie | Planned for scoped, reviewable tasks. |
| Claude Code | Research, data exploration and project setup. |

## Workflow

How the work is split between the developer and the AI tools, and how the results are checked. To be filled in as the workflow settles.

## Key decisions

- **Data safety first.** The GRID data is licensed only for the hackathon. Before writing any feature, the AI set up a pre-commit hook (`scripts/check_no_grid_data.py`) that blocks data files, large JSON/CSV files and files containing real GRID series IDs, and tests that only use invented feeds.
- **Typed from day one.** mypy in strict mode, so GRID's untyped JSON is loaded into typed models instead of being passed around as dictionaries.

## Log

### 2026-11-28: research and foundations (Claude Code)

- Read the hackathon rules, the category brief and the GRID data documentation, and summarised what matters for an Operator profiler: data format, caveats (invalid series, 1 Hz positions in VCT Americas 2025) and the data license.
- Compared JetBrains Air, Junie and the JetBrains AI plans against official documentation to plan how JetBrains tools will be used.
- Set up the repository: `main` and `develop` branches, the GRID data cloned outside the project, Python 3.14 with uv, Ruff, mypy (strict) and pytest, and the pre-commit data guard with its tests.

### 2026-11-28: checking the GRID data (Claude Code)

- Profiled the event feed on three sample series, reading field names only, and then scanned the 856 valid VALORANT series in parallel, keeping only aggregate counts.
- Learned what the data can and cannot answer for an Operator profiler: the Operator shows up in inventories and in kill and damage events by weapon, there are no purchase or weapon hand-off events, and every event carries the positions of all ten players, refreshed about once per second.
- Confirmed the sample is large enough: the defending team has an Operator in 23% of defensive rounds, and 73 teams have at least 40 such rounds.
- Caught an early mistake: the ID inside a kill's actor state is not the map ID. Operator kills came out as zero until the join was fixed.

### 2026-11-28: minimap calibration (Claude Code)

- The riskiest part of 2025's scouting projects was placing game coordinates on the minimap. Before writing any UI, a throwaway script drew each map from the players' own positions in the data, which gave an objective way to check any calibration.
- With the official minimaps (used under Riot's fan policy, never committed), the AI wrote `ophunter maps fetch` and `ophunter maps check`: the check projects real positions onto the minimap and counts how many land on drawn pixels. Lotus scored 100% of 75,934 positions on the first try.
- A small PNG reader in the standard library keeps the core free of dependencies; the tests build tiny PNGs and GRID-shaped feeds by hand, so no real data enters the repository.

### 2026-11-29: round engine (Claude Code)

- Wrote the round engine: from a GRID feed to typed rounds with sides, economy, who holds the Operator, the first kill with its weapon, Operator hits, the plant and every player's positions while alive. `ophunter build` parses a whole map in parallel; `ophunter rounds` lists a series.
- Validated it against the official scores instead of trusting it: at first 323 of 330 Lotus maps matched. The AI traced the rest to two quirks of the feed, rounds that are undone and replayed (events prefixed with `!`) and "ghost" rounds with no winner, and fixed both. Now all 330 match.
- Because of the ghost rounds, "round 13" is not always the second-half pistol, so pistols are detected from the side switch. The economy cut-offs (eco, force, full) come from the real distribution of team equipment value, not from guesses.

### 2026-11-29: zones and a manual audit (Claude Code)

- Zones come from the named callouts of each map: a position belongs to the nearest one, and a phase belongs to the zone where the player spends most of it, weighted by time.
- The first rule for "forward or back" worked position by position, and the audit caught the flaw: the same zone came out forward in one round and back in another. A coach could not read that in ten seconds, so forward became a property of the zone, with per-map overrides for a coach to correct.
- `ophunter audit` draws twenty sampled Operator openings on the minimap for a human to check. It also surfaced the open question that only a real coach can settle: whether an Operator at the mouth of a corridor, right next to the site, counts as forward. The answer was to stop calling it "forward": the product now says "outside the site" or "on site or behind", which is exactly what is measured.

### 2026-12-22: out-of-sample profile validation (Junie)

- Added a cache-only Python/CLI validation that tests historical Operator profile readings against later matches, with explicit sample gates, a simple reference, grouped uncertainty estimates and reproducible synthetic tests.

### 2026-12-22: reliability labels and zone-led briefing (Junie, then Claude Code)

- Junie added the optional schema-2 reliability export, the map-wide Operator agent rates, the reliability labels and the `/method` page.
- A first briefing led with the carrier because it was the most repeatable reading. The developer questioned its use to a coach, so the headline went back to the zone, with the carrier on one supporting line; Claude Code reviewed the work and implemented this last change.
- The phase selector changes only the zone and the map. The carrier line and the zone headline each follow one tested rule, shared by the Briefing and the IGL sheet, covering shared, past or recently changed carriers, small samples and zones within one round of each other. The last two came from the developer reviewing real screens.
- `/method` remains outside main navigation; it shows one base result per reading, with current-roster and agent comparisons under the carrier. Synthetic web tests cover both rules, legacy exports, ties and phase changes.

## What AI accelerated

To be filled in at the end, with concrete examples and time saved.
