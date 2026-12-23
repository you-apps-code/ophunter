# OpHunter: Operator Scouting for Coaches

See when a rival brings out the Operator, who carries it and where it has been seen in each part of the round. OpHunter turns pro match data into a scouting briefing with the sample behind every pattern, and says which patterns held up in later matches.

**Try it: <https://ophunter-f13bc.web.app>** (20 teams, no account or installation)

Built for the [Cloud9 x JetBrains: Sky's The Limit Hackathon 2026](https://cloud9.devpost.com/), Category 1: VALORANT Tactical Scouting, Utility Placement & Operator Profiler.

## What it does

OpHunter is a preparation tool for VALORANT coaching staff, used before a match. It does not run during live games. Pick an opponent and a map, and it shows how that team uses the Operator on defense:

| Section | What a coach gets |
|---|---|
| **Briefing** | When the Operator appears, who carries it and the zone where it has been seen most, beside the map |
| **Positions** | Where the carrier was in each part of the round, one point per round, with filters for buy type and player |
| **First contact** | What happens with the opening kill when the Operator is out |
| **Economy** | Which buys bring it out, whether it survives into the next round, and the rounds where they could afford it but did not carry it |
| **Rounds** | The rounds behind every number, the ones that fit and the exceptions, each with a 2D replay |
| **IGL sheet** | One printable page with the main reads and the coach's own notes |

Two rules apply everywhere:

- **Every pattern shows its sample.** A figure reads "11 of 35 rounds", and opens those rounds. Small samples are marked.
- **Past positions are not a forecast.** Each read is labelled "Tends to repeat", "History only" or "Not tested", from a test that builds profiles on older matches and scores them on later ones. The [method page](https://ophunter-f13bc.web.app/method) shows the results and their limits.

OpHunter reports player positions, not where they were looking: GRID gives the view direction only when an ability is cast.

## Data

OpHunter uses the official esports data from GRID provided for the hackathon ([cloud9esports/stl-hackathon-2026-grid-starter](https://github.com/cloud9esports/stl-hackathon-2026-grid-starter)).

**The data is not included in this repository and must never be committed.** It is licensed only for building and judging hackathon projects. Clone it next to this project, outside it, and point `STL_DATA_DIR` to that folder (see `.env.example`).

## Run it with the full data

Requirements: [uv](https://docs.astral.sh/uv/) (it installs Python 3.14 for you), Node.js 20+ with [pnpm](https://pnpm.io/), and about 1.4 GB for the GRID data.

```bash
# 1. The GRID data, next to this folder
git clone https://github.com/cloud9esports/stl-hackathon-2026-grid-starter ../ophunter-stl-hackathon-2026-grid-starter
export STL_DATA_DIR=../ophunter-stl-hackathon-2026-grid-starter
export OPHUNTER_CACHE_DIR=cache

# 2. One map, from the event files to the web data
uv sync
uv run ophunter maps fetch --map lotus     # downloads the minimap and its calibration
uv run ophunter build --map lotus          # reads every series on the map (a few minutes)
uv run ophunter validate --map lotus       # tests the reads on later matches
uv run ophunter export --full --map lotus

# 3. The web app
pnpm --dir web install
OPHUNTER_EXPORT_DIR=../cache/export/full pnpm --dir web dev --host 127.0.0.1
```

Open the URL that Vite prints (normally `http://127.0.0.1:5173/`).

- **More maps:** repeat `maps fetch` and `build` for each one, run `validate` without `--map`, and pass every map to `export` with its own `--map`. The full export has 12 maps and takes about 860 MB.
- **Fewer teams:** add `--team NAME_OR_ID` to `export`. It can be repeated.
- **One map alone** has too few teams to judge most reads, so they appear as "Not tested".

## How it works

```text
GRID event files ─> rounds ─> profile ─┐
                                       ├─> static JSON ─> web app
official minimap ─> named zones ───────┘        ▲
                      validation on later matches
```

- **Python core** (`src/ophunter/`): rebuilds each round (sides, economy, inventories, kills, positions), places it on the map and computes the profile. All the business logic is here. It has no runtime dependencies outside the standard library.
- **Validation** (`validation.py`): the first half of a team's matches on a map builds the profile, the second half scores it, and each read is compared with a simple reference.
- **Web app** (`web/`): React and TypeScript. It reads static JSON files, so there is no server or database. Its own rules only decide how to present a figure, for example when two zones share the headline.

Details worth knowing:

- Opponent, map, filters, phase and selected round are in the URL, so a view can be shared or reloaded.
- Profiles are precomputed for every combination of roster (all or current), period (all, last 6 or last 3 months) and patch (all or latest). Periods end on the team's latest defensive round on that map.
- `manifest.json` uses `schema_version` 2. `reliability_path` and the map-wide agent rates are optional: older exports open and show "Not tested".
- In local development the IGL sheet saves notes under the ignored `cache/notes/`. Elsewhere they stay in the browser.
- The web build contains only the interface. Never copy a full export into `web/public/`, `web/dist/` or a hosted deployment.

## Public demo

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
says that it is a demo and which maps have replays, marks the rounds that have one and explains what
is missing. Hosted builds keep coach notes in the browser and send them nowhere.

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
pnpm --dir web exec tsc --noEmit
pnpm --dir web test
pnpm --dir web build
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

- **PyCharm** is the project's IDE. Its shareable settings are in [`.idea/`](.idea).
- **JetBrains Air**, inside PyCharm, is where Junie's tasks were run and followed.
- **Junie** built three central parts: the query service and static export (`queries.py`, `export.py`), the first web app and coach dashboard (`web/`), and the validation on later matches (`validation.py`) with the labels and method page that show its results.

Its commits carry `Co-authored-by: Junie`, so you can list them:

```bash
git log --oneline --grep="Junie <junie@jetbrains.com>"
```

Claude Code wrote the round engine, zones and profile, reviewed Junie's work and extended the dashboard. How the work was split, checked and corrected is in [AI_SHOWCASE.md](AI_SHOWCASE.md).

## License

[MIT](LICENSE). The license covers this project's code only, not the GRID data.

OpHunter was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

OpHunter isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc. This project is not endorsed by Cloud9 or GRID either.
