# AI Showcase

How OpHunter was built with AI agents, for the "Best AI-Powered Workflow Story" prize of the Cloud9 x JetBrains: Sky's The Limit Hackathon 2026.

**In short:** one developer directed two agents. Junie, in JetBrains Air inside PyCharm, built the export, the dashboard and the validation. Claude Code built the round engine and reviewed Junie's work. Neither agent's output was accepted because it looked right: it had to match official scores, real positions or later matches.

## Tools

| Tool | Role in OpHunter |
|---|---|
| PyCharm (JetBrains IDE) | The project's IDE |
| JetBrains Air | Where Junie's tasks were run and followed, inside PyCharm |
| Junie | Query service and static export, first web app and coach dashboard, validation on later matches, reliability labels and method page |
| Claude Code | Data exploration, round engine, zones, profile and replay; reviews of Junie's work; later dashboard changes and the public demo |

The commits show who did what: each one names its agent as co-author.

## Workflow

1. **The developer sets the goal** and decides what the product should say to a coach.
2. **One bounded task at a time.** Junie got a written brief with the scope, what not to touch and the checks to pass.
3. **The agent runs the checks:** formatting, types, tests, builds and a guard that blocks GRID data.
4. **The other agent reviews** the diff against the code and the real data, and writes the corrections as the next brief. While Junie worked, Claude Code did not edit files.
5. **The developer looks at the real screens** and has the last word.

Both agents follow the same rules in [AGENTS.md](AGENTS.md): what the data licence allows, what is out of scope, and that every pattern must show its sample.

## The review that changed a result

The validation tests whether a pattern from older matches holds in later ones. Junie's first version ran on all twelve maps and passed its tests. The review found that it scored the usual carrier on rounds where nobody had an Operator, so the figure did not answer the question.

Junie corrected it to score only later rounds with an Operator, with a fair reference for each round, and added tests for that case. The validation also gave an answer nobody wanted: a team's favorite opening zone does not predict the next one. That became the core of the product. The app now labels that read "History only".

## Where the developer changed the product

- **The headline.** After the validation, the Briefing led with the carrier, the most repeatable read. The developer asked what use that was to a coach who already knows the player. The headline went back to the zone, with its label beside it.
- **Recent changes and close calls.** The developer picked one real screen and asked for an honest opinion of it. It led with a carrier who had since been replaced, and gave the headline to a zone that was ahead by one round. The app now puts a recent change of carrier first, and zones within one round of each other share the headline.

## Key decisions

- **Data safety first.** The GRID data is licensed only for the hackathon. Before writing any feature, the AI set up a pre-commit hook (`scripts/check_no_grid_data.py`) that blocks data files, large JSON/CSV files and files containing real GRID series IDs, and tests that only use invented feeds.
- **Typed from day one.** mypy in strict mode, so GRID's untyped JSON is loaded into typed models instead of being passed around as dictionaries.
- **Check against something external.** Official scores for the rounds, real positions for the maps, later matches for the patterns.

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

### 2026-12-05: export, web app and dashboard (Junie, then Claude Code)

- Junie proposed and recorded the web stack: a static site over JSON files, with no server, because a profile takes milliseconds to compute once a map is loaded.
- It then built the query service and the export, a pilot screen, the coach dashboard, and the filters and replay of every defensive round. Each step was its own commit.
- The same day the pipeline went from one map to twelve. Every map had to pass the calibration check, with at least 95% of real positions on the drawn minimap, before it was included.
- Claude Code reviewed the result and reworked three screens: the landing page (opponent first, then map), the Briefing and Positions.

### 2026-12-22: out-of-sample profile validation (Junie)

- Added a cache-only Python/CLI validation that tests historical Operator profile readings against later matches, with explicit sample gates, a simple reference, grouped uncertainty estimates and reproducible synthetic tests.

### 2026-12-22: reliability labels and zone-led briefing (Junie, then Claude Code)

- Junie added the optional schema-2 reliability export, the map-wide Operator agent rates, the reliability labels and the `/method` page.
- A first briefing led with the carrier because it was the most repeatable reading. The developer questioned its use to a coach, so the headline went back to the zone, with the carrier on one supporting line; Claude Code reviewed the work and implemented this last change.
- The phase selector changes only the zone and the map. The carrier line and the zone headline each follow one tested rule, shared by the Briefing and the IGL sheet, covering shared, past or recently changed carriers, small samples and zones within one round of each other. The last two came from the developer reviewing real screens.
- `/method` remains outside main navigation; it shows one base result per reading, with current-roster and agent comparisons under the carrier. Synthetic web tests cover both rules, legacy exports, ties and phase changes.

### 2026-12-23: public demo (Claude Code)

- The demo export writes only what an explicit list names, and stops if it finds anything it cannot match. The demo build refuses any other export.
- Before publishing, a script opened every page of the demo on desktop and mobile sizes and looked for failed requests, console errors and horizontal overflow.
- The developer asked for more teams and for a replay of every round after trying the first version, which had two teams and three replays.
- Before pushing the repository, the AI compared every version of every file with the real data. It found one web test with zone counts copied from a real team and replaced them with invented numbers.

## What AI accelerated

We did not measure the time saved, so there is no figure here. The commit history shows the pace:

- **2026-11-28 and 29:** from an empty repository to a round engine that matches every official Lotus score, with zones, profiles and 2D replays.
- **2026-12-05:** from no web app to a dashboard over twelve maps, in one day.
- **2026-12-22:** the validation, its correction, the labels and two redesigns of the Briefing.

It also made some checks affordable that a small project would usually skip: comparing every round with the official scores, testing patterns on later matches, and opening every page of the demo.

## What did not work

- An agent's passing tests did not prove that a figure meant what we thought. Reviewing the question mattered more than reviewing the code.
- Junie reached its usage limit during the last redesign, and Claude Code finished it. Small commits and written briefs made that change of hands easy.
- Agents add detail by default. Several of the developer's corrections were about removing it, or saying it more simply.
