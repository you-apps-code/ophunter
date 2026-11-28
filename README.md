# OpHunter: Operator Scouting for Coaches

Know where the rival's Operator will be before the round starts. OpHunter turns pro match data into economy-aware sniper and defensive setup maps, with the sample behind every pattern.

> Status: early development for the [Cloud9 x JetBrains: Sky's The Limit Hackathon 2026](https://cloud9.devpost.com/), Category 1 (VALORANT Tactical Scouting, Utility Placement & Operator Profiler).

## What it does

OpHunter is a pre-match scouting tool for VALORANT coaching staff. Given an opponent and a map, it shows:

- **Economy timeline:** round by round, when the opponent buys or keeps the Operator, and the rounds where they could afford it but did not.
- **Operator profile:** who carries it, where they set up on defense early, mid and late in the round, their Operator kills, and when it changes hands.
- **Defensive setup:** where the five defenders start, with the Operator highlighted.

Every pattern shows its sample size and links to the rounds behind it, so a coach can check the evidence.

It is a preparation tool used before a match. It does not run during live games.

## Data

OpHunter uses the official esports data from GRID provided for the hackathon ([cloud9esports/stl-hackathon-2026-grid-starter](https://github.com/cloud9esports/stl-hackathon-2026-grid-starter)).

**The data is not included in this repository and must never be committed.** It is licensed only for building and judging hackathon projects. Clone it next to this project as `ophunter-stl-hackathon-2026-grid-starter` (so both folders sort together) and point `STL_DATA_DIR` to it (see `.env.example`).

## Run

Setup and run instructions will be added as the implementation lands.

## Built with JetBrains

Details on the JetBrains tools used and what each one did will be documented here.

## License

[MIT](LICENSE). The license covers this project's code only, not the GRID data.

VALORANT is a trademark of Riot Games, Inc. This project is not endorsed by Riot Games, Cloud9 or GRID.
