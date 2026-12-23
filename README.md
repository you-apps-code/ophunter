# OpHunter: Operator Scouting for Coaches

See when a rival brings out the Operator, where it has been seen in each phase of the round, and who usually carries it. OpHunter turns pro match data into a scouting briefing with the sample behind every pattern, and says which patterns held up in later matches; past positions are not a forecast.

> Demo: <https://ophunter-f13bc.web.app> (a selection of teams and maps).
>
> Status: early development for the [Cloud9 x JetBrains: Sky's The Limit Hackathon 2026](https://cloud9.devpost.com/), Category 1 (VALORANT Tactical Scouting, Utility Placement & Operator Profiler).

## What it does

OpHunter is a pre-match scouting tool for VALORANT coaching staff. Given an opponent and a map, it shows:

- **Economy timeline:** round by round, when the opponent buys or keeps the Operator, and the rounds where they could afford it but did not.
- **Operator profile:** who carries it, their agent history, where the Operator has been positioned by round phase, Operator kills, and when it changes hands.
- **Reliability:** which readings tended to improve on a cross-team reference, which were not shown to help, and where there were not enough teams to test.

Every pattern shows its sample size and links to the rounds behind it, so a coach can check the evidence.

It is a preparation tool used before a match. It does not run during live games.

## Data

OpHunter uses the official esports data from GRID provided for the hackathon ([cloud9esports/stl-hackathon-2026-grid-starter](https://github.com/cloud9esports/stl-hackathon-2026-grid-starter)).

**The data is not included in this repository and must never be committed.** It is licensed only for building and judging hackathon projects. Clone it next to this project as `ophunter-stl-hackathon-2026-grid-starter` (so both folders sort together) and point `STL_DATA_DIR` to it (see `.env.example`).

## Run

### Local coach dashboard

The local web app reads the static JSON created by the CLI. Keep the GRID clone and all derived
exports outside tracked web assets; the full export lives under ignored `cache/` and is served only
by Vite's development server. The Proposal 3 coach dashboard starts at `/` and keeps opponent, map,
roster, period, patch, phase, evidence and selected-round state in the URL. It has a fixed visual
system (no temporary theme selector), with Briefing, Positions, First contact, Economy, Rounds and
IGL sheet sections. The Briefing leads with when the Operator appears and the zone where it was seen
most in the selected phase, beside the map, with the carrier on one supporting line. Three reads for
the IGL and any deduction note follow. The phase selector changes the zone and the map, not the
carrier, and zones within one round of each other share the headline: two are both named, and three
or more are reported as no fixed spot. When someone else has carried the Operator in the last three
matches with one, that player comes first and the overall figure second, unless the player is no
longer in the current roster. `/method` explains the validation and is linked from the Briefing and
footer, not the main navigation. The former pilot remains available as a backup at `/pilot` without
a navigation link.

Every exported figure shows its `X/N` sample and opens the corresponding rounds on the Rounds page;
the local export includes a replay for every defensive round. Positions shows one observed point per
round and phase: where the Operator carrier spent the most time inside that phase's most common zone.
Buy-type and carrier filters work in every phase. Profiles are precomputed for all/current rosters,
all/last 6 months/last 3 months, and all/latest major patch; date windows are inclusive calendar months
ending on that opponent's latest defensive round on the map. A filter combination with no rounds is
omitted and the dashboard offers a reset. The IGL sheet saves staff notes under ignored `cache/notes/`
through Vite's local endpoint, with a `localStorage` fallback marked as browser-only. The
dashboard uses maps present in that export; the current local corpus covers 12 maps, with Summit
intentionally excluded.

Full exports keep `schema_version` 2. `manifest.json` has the optional `reliability_path`, which is
`null` when no `cache/validation/validation.json` exists; otherwise it points to `reliability.json`,
containing only aggregate (`total`) validation rows and test constants, with no local paths. Each
`maps/<map>.json` may include `operator_agents`, the map-wide agent Operator/defense-round counts and
rate for agents meeting the minimum sample. The web data layer treats both fields as optional, so
older exports still open and show “Not tested”. Run `validate` before `export --full` to include
reliability results.

The commands below show a smaller, single-map Lotus setup. To reproduce the current 12-map coverage,
repeat `maps fetch` and `build` for each included map and pass each map with a separate `--map` flag
to `export`; the all-team export is about 860 MB in the current corpus.

From the project root, set `STL_DATA_DIR` to the local GRID clone and run:

```bash
export STL_DATA_DIR=../ophunter-stl-hackathon-2026-grid-starter
export OPHUNTER_CACHE_DIR=cache
uv sync
uv run ophunter maps fetch --map lotus   # only after approving the minimap download
uv run ophunter build --map lotus
uv run ophunter validate --map lotus
uv run ophunter export --full --map lotus --team Wadadaa --team Cloud9
pnpm --dir web install
OPHUNTER_EXPORT_DIR=../cache/export/full pnpm --dir web dev --host 127.0.0.1
```

Open the local URL printed by Vite (normally `http://127.0.0.1:5173/`). `--team` can be repeated;
without it, `export --full` exports every team with defensive rounds on the selected map. The web
build contains the interface only and does not embed the full export; `file://` and `pnpm preview`
do not serve local full exports.

Never copy a full export into `web/public/data/`, `web/dist/` or a hosted deployment.

### Public demo

A hosted demo contains only what an explicit allowlist names: profiles by team ID and map, and single
replay rounds. The list identifies real matches, so keep it in an ignored folder, not in the
repository. Its format, with invented values:

```json
{
  "teams": [{ "team_id": "0001", "maps": ["haven"] }],
  "replays": [{ "map": "haven", "game_id": "invented-game", "round": 7 }]
}
```

```bash
uv run ophunter export --demo --allowlist cache/demo-allowlist.json
pnpm --dir web build:demo      # writes the site to cache/demo-site
pnpm --dir web preview:demo    # check it locally
```

`export --demo` writes nothing without a valid list, rejects unknown fields, teams without defense
rounds and replays that are not a defense round of a listed team, and replaces `cache/export/demo` as
a whole so nothing from an earlier list stays behind. It prints every file it writes. The web app
says that it is a demo and which maps have replays, marks the rounds that have a replay and explains what is missing. Hosted
builds keep coach notes in the browser and send them nowhere.

`cache/demo-site` is a static single-page app: the host must serve it at the root of a domain and
answer unknown paths with `index.html`. Upload that folder directly. Do not deploy it from Git: the
exported data must not enter a repository or one of its branches.

`firebase.json` has the configuration for Firebase Hosting. To check the site in the local emulator
and publish it (this makes the exported demo public):

```bash
firebase emulators:start --only hosting --project demo-ophunter   # http://127.0.0.1:5055
firebase deploy --only hosting --project YOUR_PROJECT_ID
```

The current demo is at <https://ophunter-f13bc.web.app>.

## Development

Requirements: [uv](https://docs.astral.sh/uv/) (it installs Python 3.14 for you), Node.js 20+ with pnpm, and a local clone of the GRID data next to this folder.

```bash
uv sync                                    # create .venv with Python 3.14 and the dev tools
git config core.hooksPath scripts/hooks    # enable the hook that blocks GRID data in commits
```

Checks to run before calling a change done:

```bash
uv run ruff format --check .
uv run ruff check .
uv run mypy
uv run pytest
```

Tests never use real GRID data: they build small invented feeds with the same format. Write anything derived from the data to an ignored folder such as `cache/`. To check every tracked file (for example before making the repository public), run `python3 scripts/check_no_grid_data.py --all`.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).

## Command line

The core is a Python library with a command-line interface. Every query prints readable text, and `--json` where available.

```bash
uv run ophunter maps fetch --map lotus     # download the minimap and its calibration into cache/
uv run ophunter maps check --map lotus     # share of real positions that land on the minimap
uv run ophunter build --map lotus          # parse every series of the map into cache/ (minutes)
uv run ophunter rounds --map lotus --series SERIES_ID [--json]
uv run ophunter audit --map lotus          # draw sampled Operator openings for manual review
uv run ophunter profile --team NAME_OR_ID --map lotus [--json]  # Operator profile on defense
uv run ophunter validate [--map lotus] [--workers N] [--json]  # validate readings on later matches
uv run ophunter rounds --team NAME_OR_ID --map lotus [--pattern ID] [--json]  # rounds behind a figure
uv run ophunter replay --map lotus --series SERIES_ID --round N [--json]  # 2D replay of one round
uv run ophunter export --full --map lotus [--team NAME_OR_ID]  # static local web data in cache/
uv run ophunter export --demo --allowlist FILE  # public demo data, only what the list names
```

`profile` prints the reliability header (matches, dates, patches, roster, main carrier, sample level), where the Operator opens and whether it holds by round phase, what happens with the first kill and where the carrier dies, and the economy (presence by round type, continuity into the next round). Every figure is `count/total`; figures with a low sample are marked with `*`, and deductions are labelled as such. `--team` accepts a team ID or a current or former name. Filters: `--since` and `--until` (`YYYY-MM-DD`, inclusive), `--patch` (`12.08`, or `12` for every 12.x) and `--roster current` (rounds where at least 4 of the five players of the team's latest map played; `all` by default). Figures, sample levels and warnings are computed on the filtered rounds, and the header lists the filters applied.

Every figure has a pattern ID (for example `opening.0-20s.zone.c-main`). `rounds --team T --map M` lists every figure with its ID, and `--pattern ID` lists the rounds behind it, newest first, with series, rival, economy, carrier, opening zone, first kill and result, and whether each round matches the pattern or is an exception. It takes the same filters as `profile`, and the rounds come from the same computation as the figure.

`replay` prints the round's timeline (kills, Operator hits, abilities and the plant, with zones) and draws the whole round on the minimap into `cache/checks/`. With `--json` it gives the full replay for a player: the ten players, their positions over time in game units and as a 0-1 position on the minimap, and every event. View directions are not shown: GRID gives them only when an ability is cast. Rounds cached before the planter was recorded need `ophunter build` again.

`validate` reads only maps already present in `cache/rounds/`; it never rebuilds the cache or reads GRID feeds. With no `--map` it uses every cached map; repeat `--map` to select maps and use `--workers` to set the parallel process count. The aggregate JSON is written to the ignored `cache/validation/validation.json`; `--json` also prints it to stdout.

`cache/` holds data derived from GRID and the minimap images: it is ignored by git and must never be committed. Set `OPHUNTER_CACHE_DIR` to move it.

## Built with JetBrains

Details on the JetBrains tools used and what each one did will be documented here. The running log of how AI tools were used is in [AI_SHOWCASE.md](AI_SHOWCASE.md).

## License

[MIT](LICENSE). The license covers this project's code only, not the GRID data.

OpHunter was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

OpHunter isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc. This project is not endorsed by Cloud9 or GRID either.
