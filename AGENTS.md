# Agent Instructions

Instructions for AI coding agents (Claude, Junie, Codex or others, including through JetBrains Air) working on OpHunter.

## Private local context

If `.workspace/AGENTS.local.md` exists, read it first. It holds the maintainer's private context and is not part of the public repository.

## Project

OpHunter is a pre-match scouting tool for VALORANT coaches. It profiles how an opponent uses the Operator (economy, carrier, defensive positions by round phase, kills, hand-offs) and their defensive setup. Read `README.md` for the scope.

## Hard rules

- **Never commit GRID data or anything derived from it.** That covers `.zst` and `.jsonl` files, `meta/` or `series.csv` copies, and any extract, cache or database built from the data. The data is licensed only for the hackathon. Read it from a local clone outside this repository through `STL_DATA_DIR`. Check `git diff --cached --name-only` before every commit and never stage blindly with `git add -A` or `git add .`.
- The same applies to the web app: no GRID data or derived files in `web/public/`, in the built bundle or in a deployment, except the exported demo files that the data licence allows (aggregates and the listed sample rounds). Keep exports in an ignored folder.
- Only the Operator is profiled. Other snipers (Marshal, Outlaw) and Chamber's Tour de Force are out of scope.
- Report positions, not view angles: GRID gives player positions, and view direction only when an ability is cast.
- Show the sample behind every pattern (rounds and matches) and say when the sample is too small.
- Do not use Riot, Cloud9 or GRID logos or trademarks, and no Riot artwork other than the official VALORANT minimaps. Minimaps are used under Riot Games' "Legal Jibber Jabber" fan policy: keep the project free and non-commercial, show the fan-project notice (see README), and never commit the minimap images (fetch them into an ignored folder).
- No real secrets in the repository. Document variables in `.env.example`.
- If a data-processing tool offers to exclude inputs from training or retention, enable it.

## Working rules

- Keep changes small and focused, and verify them (tests, builds, or running the app) before calling them done.
- Record important decisions in the project documentation.

## Web app

- The web app lives in `web/` and uses pnpm.
- Keep data access (API calls or exported JSON files) in its own layer, separate from components, with types that match the JSON contract of the core.
- Business logic stays in the Python core; the web app only displays its results.
- Cover loading, error and empty states, keyboard navigation, readable contrast and labels on controls. Check desktop and mobile.
