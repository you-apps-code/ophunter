"""Operator profile of one team on one map, on defense: header, opening, first kill and economy.

Every figure is a ``Share`` (``count/total``) that carries the matches behind its denominator and
the sample level, so a coach always sees how much evidence there is. Facts (inventory, kills,
positions) and deductions (origin of the Operator, "could afford it") are kept apart, and the
deductions say so in their names.

- **Operator round:** a defense round where at least one player of the team holds the Operator
  when the action starts.
- **Carrier of a round:** the team's main carrier if they hold it that round, otherwise the first
  player holding it. The main carrier is whoever holds it in the most Operator rounds.
"""

import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from ophunter.economy import (
    HEAVY_SHIELD_PRICE,
    OPERATOR_PRICE,
    RoundType,
    operator_carriers,
    operator_origin,
    round_type,
)
from ophunter.rounds import OPERATOR, PlayerRound, Round, iter_rounds_of_side
from ophunter.zones import MapGeometry, Presence, phases, position_at, presence

SIDE = "defender"
OPENING_PHASE = "0-20s"
TOP_ZONES = 3
ROSTER_SIZE = 5
CURRENT_ROSTER_MIN_PLAYERS = 4
"""A round counts as the current roster if at least this many of its five players are in it."""

# Sample levels (decided 2026-11-28): they never filter anything, they decide the warning.
SOLID_MIN_ROUNDS, SOLID_MIN_MATCHES = 20, 5
MEDIUM_MIN_ROUNDS, MEDIUM_MIN_MATCHES = 10, 3


class SampleLevel(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    SOLID = "solid"


def sample_level(rounds: int, matches: int) -> SampleLevel:
    if rounds >= SOLID_MIN_ROUNDS and matches >= SOLID_MIN_MATCHES:
        return SampleLevel.SOLID
    if rounds >= MEDIUM_MIN_ROUNDS and matches >= MEDIUM_MIN_MATCHES:
        return SampleLevel.MEDIUM
    return SampleLevel.LOW


@dataclass(frozen=True, slots=True)
class Share:
    """``count`` of ``total`` rounds, with the matches behind ``total``.

    ``pattern`` names the figure; ``ophunter rounds --pattern`` lists the rounds behind it.
    """

    count: int
    total: int
    matches: int
    level: SampleLevel
    pattern: str = ""

    def __str__(self) -> str:
        return f"{self.count}/{self.total}"


type RoundKey = tuple[str, int]
"""(game ID, round number)."""


def round_key(r: Round) -> RoundKey:
    return r.game_id, r.number


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.casefold()).strip("-") or "unknown"


@dataclass(frozen=True, slots=True)
class Evidence:
    """The rounds behind one figure: its denominator and which of them match."""

    pattern: str
    label: str
    share: Share
    rounds: tuple[RoundKey, ...]
    matched: frozenset[RoundKey]


@dataclass(frozen=True, slots=True)
class RoundRow:
    """One defense round as the evidence lists show it."""

    series_id: str
    game_id: str
    number: int
    date: str
    patch: str
    rival: str
    round_type: str
    carrier: str | None
    agent: str | None
    opening_zone: str | None
    """Carrier's zone in 0-20 s."""
    first_kill: str | None
    """``operator_kill``, ``carrier_dies_first`` or ``other`` (Operator rounds only)."""
    won: bool


class _Recorder:
    """Builds every share and keeps the rounds behind it, so figures and evidence never diverge."""

    def __init__(self) -> None:
        self.evidence: dict[str, Evidence] = {}

    def share(
        self, pattern: str, label: str, denominator: Sequence[Round], matched: Iterable[Round]
    ) -> Share:
        keys = tuple(round_key(r) for r in denominator)
        hits = frozenset(round_key(r) for r in matched) & frozenset(keys)
        matches = len({r.game_id for r in denominator})
        result = Share(len(hits), len(keys), matches, sample_level(len(keys), matches), pattern)
        self.evidence[pattern] = Evidence(pattern, label, result, keys, hits)
        return result

    def named(
        self,
        prefix: str,
        label: str,
        groups: dict[str, list[Round]],
        denominator: Sequence[Round],
        limit: int | None = None,
        geometry: MapGeometry | None = None,
    ) -> tuple[Named, ...]:
        """One share per group, largest first; ``label`` takes ``{name}``."""
        ordered = sorted(groups.items(), key=lambda item: -len(item[1]))[:limit]
        return tuple(
            Named(
                name,
                self.share(f"{prefix}.{slug(name)}", label.format(name=name), denominator, rs),
                geometry.is_outside_site(name) if geometry else None,
            )
            for name, rs in ordered
        )


@dataclass(frozen=True, slots=True)
class Named:
    """A share with a label: a zone, a phase, a round type, an agent or a player."""

    name: str
    share: Share
    outside_site: bool | None = None
    """Only for zones: whether the zone is outside the site, toward the attackers."""


@dataclass(frozen=True, slots=True)
class Carrier:
    player_id: str
    name: str
    share: Share
    """Operator rounds where this player held it."""
    agents: tuple[Named, ...]


@dataclass(frozen=True, slots=True)
class CurrentRoster:
    """The five players of the team's latest map, used by ``--roster current``."""

    player_ids: tuple[str, ...]
    names: tuple[str, ...]
    as_of: str
    """Date of the latest map those players come from."""
    min_players: int = CURRENT_ROSTER_MIN_PLAYERS


@dataclass(frozen=True, slots=True)
class Filters:
    """Which defense rounds enter the profile. Dates are ISO (``YYYY-MM-DD``), both inclusive."""

    since: str | None = None
    until: str | None = None
    patch: str | None = None
    """Exact patch (``12.08``) or prefix (``12`` takes every 12.x)."""
    roster: CurrentRoster | None = None
    """``None`` keeps every roster."""

    @property
    def active(self) -> bool:
        return any(v is not None for v in (self.since, self.until, self.patch, self.roster))

    def keeps(self, r: Round, team_id: str) -> bool:
        day = _date(r.action_started_at)
        if self.since is not None and day < self.since:
            return False
        if self.until is not None and day > self.until:
            return False
        if self.patch is not None and not (
            r.patch == self.patch or r.patch.startswith(f"{self.patch}.")
        ):
            return False
        if self.roster is not None:
            current = set(self.roster.player_ids)
            playing = sum(p.player_id in current for p in r.players_of(team_id))
            if playing < self.roster.min_players:
                return False
        return True


def roster_from_rounds(rounds: Iterable[Round], team_id: str) -> CurrentRoster | None:
    """Fallback current roster: the team's players in its latest round among ``rounds``."""
    mine = [r for r in rounds if any(t.team_id == team_id for t in r.teams)]
    if not mine:
        return None
    latest = max(mine, key=lambda r: (r.action_started_at, r.number))
    players = latest.players_of(team_id)
    return CurrentRoster(
        tuple(p.player_id for p in players),
        tuple(p.name for p in players),
        _date(latest.action_started_at),
    )


@dataclass(frozen=True, slots=True)
class Header:
    team_id: str
    team_name: str
    map_name: str
    side: str
    matches: int
    first_date: str
    last_date: str
    patches: tuple[str, ...]
    defense_rounds: int
    operator_rounds: Share
    """Defense rounds that start with the Operator."""
    level: SampleLevel
    """Sample level of the Operator rounds, the base of every pattern below."""
    roster: tuple[Named, ...]
    """Players by defense rounds played."""
    main_carrier: Carrier | None
    warnings: tuple[str, ...]
    filters: Filters = Filters()


@dataclass(frozen=True, slots=True)
class PhaseOpening:
    phase: str
    zones: tuple[Named, ...]
    """Most frequent zones of the carrier in the phase, over the rounds they were alive."""
    outside_site: Share
    holds_opening_zone: Share | None
    """Same zone as in 0-20 s, over rounds alive in both phases (``None`` for 0-20 s)."""


@dataclass(frozen=True, slots=True)
class FirstKill:
    operator_kill: Share
    """The round's first kill is an Operator kill by the team."""
    carrier_dies_first: Share
    other: Share
    carrier_deaths: int
    death_zones: tuple[Named, ...]
    death_phases: tuple[Named, ...]
    operator_kills: int
    rounds_with_operator_kill: Share


@dataclass(frozen=True, slots=True)
class Economy:
    by_round_type: tuple[Named, ...]
    """Operator rounds over defense rounds of each economic type."""
    origin_deduction: tuple[Named, ...]
    """Bought, kept or received (a deduction) for the carrier of each Operator round."""
    ends_with_operator: Share
    """Operator rounds where the team still holds it when the round ends."""
    has_it_next_round: Share
    """Of those, with a next defense round (no side switch), the team holds it at the next buy."""
    could_afford_not_carried_deduction: Share | None
    """Main carrier's non-pistol rounds with money for the Operator and heavy shields, where
    they did not carry it."""


@dataclass(frozen=True, slots=True)
class Profile:
    header: Header
    opening: tuple[PhaseOpening, ...]
    first_kill: FirstKill
    economy: Economy
    rows: dict[RoundKey, RoundRow]
    """Every defense round of the profile."""
    evidence: dict[str, Evidence]
    """Pattern ID -> the rounds behind that figure."""
    positions: dict[RoundKey, tuple[Presence, ...]] = field(default_factory=dict)
    """The selected carrier's observed positions by phase for each Operator round."""


def profile_to_dict(p: Profile) -> dict[str, Any]:
    """The figures only; the rounds behind each one come from ``evidence_to_dict``."""
    return {
        "header": asdict(p.header),
        "opening": [asdict(o) for o in p.opening],
        "first_kill": asdict(p.first_kill),
        "economy": asdict(p.economy),
    }


def _date(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, UTC).date().isoformat()


def _group(items: Iterable[tuple[str, Round]]) -> dict[str, list[Round]]:
    groups: dict[str, list[Round]] = {}
    for name, r in items:
        groups.setdefault(name, []).append(r)
    return groups


def _player(r: Round, player_id: str) -> PlayerRound | None:
    return next((p for p in r.players if p.player_id == player_id), None)


def _carrier_of(r: Round, team_id: str, main_id: str | None) -> PlayerRound | None:
    carriers = operator_carriers(r, team_id)
    return next((p for p in carriers if p.player_id == main_id), carriers[0] if carriers else None)


def _warnings(players: int, patches: Sequence[str], op_level: SampleLevel) -> list[str]:
    warnings = []
    if op_level is SampleLevel.LOW:
        warnings.append(
            f"Low sample: fewer than {MEDIUM_MIN_ROUNDS} Operator rounds or "
            f"{MEDIUM_MIN_MATCHES} matches; read it as a hint."
        )
    if players > ROSTER_SIZE:
        warnings.append(f"Mixed rosters: {players} players across the sample.")
    majors = {patch.split(".")[0] for patch in patches if patch}
    if len(majors) > 1:
        warnings.append(f"Mixed major patches: {', '.join(sorted(majors))}.")
    return warnings


def _header(
    rec: _Recorder,
    team_id: str,
    map_name: str,
    defense: Sequence[Round],
    op_rounds: Sequence[Round],
    carriers: dict[RoundKey, PlayerRound],
    filters: Filters,
) -> Header:
    latest = max(defense, key=lambda r: r.action_started_at)
    team = latest.team(SIDE)
    names = {p.player_id: p.name for r in defense for p in r.players_of(team_id)}
    played = _group((names[p.player_id], r) for r in defense for p in r.players_of(team_id))
    patches = tuple(sorted({r.patch for r in defense if r.patch}))
    level = sample_level(len(op_rounds), len({r.game_id for r in op_rounds}))
    main: Carrier | None = None
    by_carrier = _group((carriers[round_key(r)].player_id, r) for r in op_rounds)
    if by_carrier:
        main_id, held = max(by_carrier.items(), key=lambda item: len(item[1]))
        main_name = names.get(main_id, main_id)
        agents = _group((carriers[round_key(r)].agent, r) for r in held)
        main = Carrier(
            main_id,
            main_name,
            rec.share("header.main_carrier", f"{main_name} holds the Operator", op_rounds, held),
            rec.named("header.main_carrier.agent", f"{main_name} on {{name}}", agents, held),
        )
    return Header(
        team_id=team_id,
        team_name=team.name if team else team_id,
        map_name=map_name,
        side=SIDE,
        matches=len({r.game_id for r in defense}),
        first_date=_date(min(r.action_started_at for r in defense)),
        last_date=_date(latest.action_started_at),
        patches=patches,
        defense_rounds=len(defense),
        operator_rounds=rec.share(
            "header.operator_rounds",
            "Defense rounds that start with the Operator",
            defense,
            op_rounds,
        ),
        level=level,
        roster=rec.named("header.roster", "Defense rounds played by {name}", played, defense),
        main_carrier=main,
        warnings=tuple(_warnings(len(names), patches, level)),
        filters=filters,
    )


def _opening(
    rec: _Recorder,
    op_rounds: Sequence[Round],
    where: dict[RoundKey, dict[str, Presence]],
    geometry: MapGeometry,
) -> tuple[PhaseOpening, ...]:
    result = []
    for phase in (p.name for p in phases(op_rounds[0])):
        alive = [r for r in op_rounds if phase in where[round_key(r)]]
        if not alive:
            continue
        at = {round_key(r): where[round_key(r)][phase] for r in alive}
        holds: Share | None = None
        if phase != OPENING_PHASE:
            both = [r for r in alive if OPENING_PHASE in where[round_key(r)]]
            same = [
                r for r in both if at[round_key(r)].zone == where[round_key(r)][OPENING_PHASE].zone
            ]
            holds = rec.share(
                f"opening.{phase}.holds",
                f"Carrier in the same zone in {phase} as in {OPENING_PHASE}",
                both,
                same,
            )
        result.append(
            PhaseOpening(
                phase=phase,
                zones=rec.named(
                    f"opening.{phase}.zone",
                    f'Carrier in "{{name}}" in {phase}',
                    _group((at[round_key(r)].zone, r) for r in alive),
                    alive,
                    TOP_ZONES,
                    geometry,
                ),
                outside_site=rec.share(
                    f"opening.{phase}.outside_site",
                    f"Carrier outside the site in {phase}",
                    alive,
                    [r for r in alive if at[round_key(r)].outside_site],
                ),
                holds_opening_zone=holds,
            )
        )
    return tuple(result)


def _phase_at(r: Round, t: float) -> str:
    for phase in phases(r):
        if phase.start <= t < phase.end:
            return phase.name
    return phases(r)[-1].name


def _first_kill_outcome(r: Round, team_id: str, carrier: PlayerRound) -> str:
    team_ids = {p.player_id for p in r.players_of(team_id)}
    first = r.first_kill
    if first and first.killer_id in team_ids and first.weapon == OPERATOR:
        return "operator_kill"
    if first and first.victim_id == carrier.player_id:
        return "carrier_dies_first"
    return "other"


FIRST_KILL_LABELS = {
    "operator_kill": "The round's first kill is an Operator kill by the team",
    "carrier_dies_first": "The carrier is the round's first death",
    "other": "The first kill is neither",
}


def _first_kill(
    rec: _Recorder,
    team_id: str,
    op_rounds: Sequence[Round],
    carriers: dict[RoundKey, PlayerRound],
    geometry: MapGeometry,
) -> FirstKill:
    outcomes = _group(
        (_first_kill_outcome(r, team_id, carriers[round_key(r)]), r) for r in op_rounds
    )
    death_zones: list[tuple[str, Round]] = []
    death_phases: list[tuple[str, Round]] = []
    operator_kills = 0
    with_kill: list[Round] = []
    for r in op_rounds:
        carrier = carriers[round_key(r)]
        team_ids = {p.player_id for p in r.players_of(team_id)}
        kills = [k for k in r.kills if k.killer_id in team_ids and k.weapon == OPERATOR]
        operator_kills += len(kills)
        if kills:
            with_kill.append(r)
        death = next((k for k in r.kills if k.victim_id == carrier.player_id), None)
        if death is None:
            continue
        spot = death.victim_at or position_at(r, carrier.player_id, max(0.0, death.t - 0.5))
        death_zones.append((geometry.zone(*spot) if spot else "unknown", r))
        death_phases.append((_phase_at(r, death.t), r))
    deaths = [r for _, r in death_zones]
    by_phase = _group(death_phases)
    shares = {
        name: rec.share(f"first_kill.{name}", label, op_rounds, outcomes.get(name, []))
        for name, label in FIRST_KILL_LABELS.items()
    }
    return FirstKill(
        operator_kill=shares["operator_kill"],
        carrier_dies_first=shares["carrier_dies_first"],
        other=shares["other"],
        carrier_deaths=len(deaths),
        death_zones=rec.named(
            "first_kill.death_zone",
            'Carrier dies in "{name}"',
            _group(death_zones),
            deaths,
            TOP_ZONES,
            geometry,
        ),
        death_phases=tuple(
            Named(
                p.name,
                rec.share(
                    f"first_kill.death_phase.{p.name}",
                    f"Carrier dies in {p.name}",
                    deaths,
                    by_phase[p.name],
                ),
            )
            for p in phases(op_rounds[0])
            if p.name in by_phase
        ),
        operator_kills=operator_kills,
        rounds_with_operator_kill=rec.share(
            "first_kill.operator_kill_rounds",
            "Rounds with at least one Operator kill by the team",
            op_rounds,
            with_kill,
        ),
    )


def _economy(
    rec: _Recorder,
    team_id: str,
    defense: Sequence[Round],
    op_rounds: Sequence[Round],
    carriers: dict[RoundKey, PlayerRound],
    main_id: str | None,
) -> Economy:
    by_type = _group((round_type(r, team_id).value, r) for r in defense)
    type_shares = tuple(
        Named(
            kind.value,
            rec.share(
                f"economy.type.{kind.value}",
                f"{kind.value.capitalize()} rounds with the Operator",
                rs,
                op_rounds,
            ),
        )
        for kind in (RoundType.FULL, RoundType.FORCE, RoundType.ECO, RoundType.PISTOL)
        if (rs := by_type.get(kind.value))
    )
    origins = _group(
        (str(origin), r)
        for r in op_rounds
        if (origin := operator_origin(carriers[round_key(r)])) is not None
    )
    by_key = {round_key(r): r for r in defense}
    ended = [r for r in op_rounds if any(p.operator_at_round_end for p in r.players_of(team_id))]
    followed = [r for r in ended if (r.game_id, r.number + 1) in by_key]
    kept = [
        r
        for r in followed
        if any(p.operator_at_buy_start for p in by_key[r.game_id, r.number + 1].players_of(team_id))
    ]
    could_afford: Share | None = None
    if main_id is not None:
        affordable = []
        for r in defense:
            player = _player(r, main_id)
            if r.pistol or player is None:
                continue
            if player.money_at_buy_start >= OPERATOR_PRICE + HEAVY_SHIELD_PRICE:
                affordable.append((r, player))
        could_afford = rec.share(
            "economy.could_afford",
            "Main carrier could afford the Operator and heavy shields and did not carry it "
            "(deduction)",
            [r for r, _ in affordable],
            [r for r, player in affordable if not player.operator_after_buy],
        )
    return Economy(
        by_round_type=type_shares,
        origin_deduction=rec.named(
            "economy.origin", "Carrier's Operator was {name} (deduction)", origins, op_rounds
        ),
        ends_with_operator=rec.share(
            "economy.ends_with_operator",
            "The team ends the round with the Operator",
            op_rounds,
            ended,
        ),
        has_it_next_round=rec.share(
            "economy.next_round",
            "After ending with it, the team holds it at the next buy (same side)",
            followed,
            kept,
        ),
        could_afford_not_carried_deduction=could_afford,
    )


def _row(
    r: Round,
    team_id: str,
    carrier: PlayerRound | None,
    where: dict[str, Presence],
) -> RoundRow:
    rival = next((t.name for t in r.teams if t.team_id != team_id), "?")
    opening = where.get(OPENING_PHASE)
    return RoundRow(
        series_id=r.series_id,
        game_id=r.game_id,
        number=r.number,
        date=_date(r.action_started_at),
        patch=r.patch,
        rival=rival,
        round_type=round_type(r, team_id).value,
        carrier=carrier.name if carrier else None,
        agent=carrier.agent if carrier else None,
        opening_zone=opening.zone if opening else None,
        first_kill=_first_kill_outcome(r, team_id, carrier) if carrier else None,
        won=r.winner_team_id == team_id,
    )


def build_profile(
    rounds: Iterable[Round], team_id: str, geometry: MapGeometry, filters: Filters = Filters()
) -> Profile | None:
    """The team's Operator profile on defense, or ``None`` if no defense round passes the filters.

    Every figure, sample level and warning is computed on the filtered rounds only.
    """
    defense = sorted(
        (r for r in iter_rounds_of_side(rounds, team_id, SIDE) if filters.keeps(r, team_id)),
        key=lambda r: (r.action_started_at, r.number),
    )
    if not defense:
        return None
    op_rounds = [r for r in defense if operator_carriers(r, team_id)]
    counts = Counter(p.player_id for r in op_rounds for p in operator_carriers(r, team_id))
    main_id = counts.most_common(1)[0][0] if counts else None
    carriers: dict[RoundKey, PlayerRound] = {}
    for r in op_rounds:
        carrier = _carrier_of(r, team_id, main_id)
        if carrier is not None:
            carriers[round_key(r)] = carrier
    where = {
        round_key(r): {p.phase: p for p in presence(r, carriers[round_key(r)].player_id, geometry)}
        for r in op_rounds
    }
    rec = _Recorder()
    header = _header(
        rec, team_id, geometry.calibration.map_name, defense, op_rounds, carriers, filters
    )
    if op_rounds:
        opening = _opening(rec, op_rounds, where, geometry)
        first_kill = _first_kill(rec, team_id, op_rounds, carriers, geometry)
    else:
        empty = Share(0, 0, 0, SampleLevel.LOW)
        opening, first_kill = (), FirstKill(empty, empty, empty, 0, (), (), 0, empty)
    economy = _economy(rec, team_id, defense, op_rounds, carriers, main_id)
    rows = {
        round_key(r): _row(r, team_id, carriers.get(round_key(r)), where.get(round_key(r), {}))
        for r in defense
    }
    positions = {round_key(r): tuple(where[round_key(r)].values()) for r in op_rounds}
    return Profile(header, opening, first_kill, economy, rows, rec.evidence, positions)


# --- Evidence ----------------------------------------------------------------------------------


def find_evidence(p: Profile, pattern: str) -> Evidence:
    """The evidence of one pattern ID; raises ``KeyError`` with close IDs in its message."""
    if pattern in p.evidence:
        return p.evidence[pattern]
    close = [pid for pid in p.evidence if pattern.casefold() in pid]
    raise KeyError(
        f"Unknown pattern '{pattern}'" + (f"; did you mean {', '.join(close)}?" if close else "")
    )


def evidence_rows(p: Profile, evidence: Evidence) -> list[tuple[RoundRow, bool]]:
    """The rounds behind a figure, newest first, each with whether it matches the pattern."""
    return [(p.rows[k], k in evidence.matched) for k in reversed(evidence.rounds)]


def evidence_to_dict(p: Profile, evidence: Evidence) -> dict[str, Any]:
    return {
        "pattern": evidence.pattern,
        "label": evidence.label,
        "share": asdict(evidence.share),
        "rounds": [asdict(row) | {"matches": ok} for row, ok in evidence_rows(p, evidence)],
    }


# --- Team lookup -------------------------------------------------------------------------------


class TeamLookupError(LookupError):
    def __init__(self, message: str, candidates: Sequence[tuple[str, str]] = ()) -> None:
        super().__init__(message)
        self.candidates = tuple(candidates)


def resolve_team(query: str, names: dict[str, set[str]]) -> str:
    """Team ID for an ID or a name (current or former), among ``names`` (ID -> known names).

    An exact name wins over a partial one; several matches raise with the candidates.
    """
    if query in names:
        return query
    wanted = query.casefold().strip()
    for match in (
        lambda n: n.casefold() == wanted,
        lambda n: wanted in n.casefold(),
    ):
        found = sorted(tid for tid, known in names.items() if any(match(n) for n in known))
        if len(found) == 1:
            return found[0]
        if found:
            raise TeamLookupError(
                f"'{query}' matches several teams",
                [(tid, " / ".join(sorted(names[tid]))) for tid in found],
            )
    raise TeamLookupError(f"No team matching '{query}'")


def team_names(rounds: Iterable[Round]) -> dict[str, set[str]]:
    """Names each team used in the rounds (they change between events)."""
    names: dict[str, set[str]] = {}
    for r in rounds:
        for t in r.teams:
            names.setdefault(t.team_id, set()).add(t.name)
    return names


# --- Text --------------------------------------------------------------------------------------

LOW_MARK = "*"


def _s(value: Share) -> str:
    return f"{value}{LOW_MARK if value.level is SampleLevel.LOW else ''}"


def _named(items: Iterable[Named], quote: bool = False) -> str:
    parts = []
    for item in items:
        label = f'"{item.name}"' if quote else item.name
        where = ""
        if item.outside_site is not None:
            where = ", outside the site" if item.outside_site else ", on site or behind"
        parts.append(f"{label} {_s(item.share)}{where}")
    return " · ".join(parts) or "-"


def profile_lines(p: Profile) -> list[str]:
    h = p.header
    patches = f"{h.patches[0]}-{h.patches[-1]}" if len(h.patches) > 1 else "".join(h.patches)
    lines = [
        f"{h.team_name} · {h.map_name} · defense · {h.matches} matches "
        f"({h.first_date} → {h.last_date}) · patch {patches or '?'}",
        f"{h.level.value.capitalize()} sample: {h.defense_rounds} defense rounds · "
        f"Operator in {_s(h.operator_rounds)}"
        + (
            f" · carrier {h.main_carrier.name} {_s(h.main_carrier.share)} "
            f"({', '.join(f'{a.name} {a.share.count}' for a in h.main_carrier.agents)})"
            if h.main_carrier
            else ""
        ),
        f"Roster       {', '.join(f'{r.name} {r.share.count}' for r in h.roster)}",
    ]
    first = True
    for phase in p.opening:
        holds = (
            f" · holds the 0-20s zone {_s(phase.holds_opening_zone)}"
            if (phase.holds_opening_zone)
            else ""
        )
        lines.append(
            f"{'Opening' if first else '':<12} {phase.phase:<10} {_named(phase.zones, True)}"
            f" · outside the site {_s(phase.outside_site)}{holds}"
        )
        first = False
    fk = p.first_kill
    if h.operator_rounds.count:
        lines += [
            f"{'First kill':<12} Operator kill {_s(fk.operator_kill)} · carrier dies first "
            f"{_s(fk.carrier_dies_first)} · other {_s(fk.other)}",
            f"{'':<12} Carrier deaths {fk.carrier_deaths}: {_named(fk.death_zones, True)}"
            f" | {_named(fk.death_phases)}",
            f"{'':<12} Operator kills {fk.operator_kills}, in "
            f"{_s(fk.rounds_with_operator_kill)} rounds",
        ]
    e = p.economy
    lines += [
        f"{'Economy':<12} {_named(e.by_round_type)}",
        f"{'':<12} Ends the round with the Operator {_s(e.ends_with_operator)} → holds it at "
        f"the next buy {_s(e.has_it_next_round)}",
        f"{'':<12} Origin (deduction): "
        f"{' · '.join(f'{o.name} {o.share.count}' for o in e.origin_deduction) or '-'}",
    ]
    if e.could_afford_not_carried_deduction is not None:
        lines.append(
            f"{'':<12} Main carrier could afford it and did not carry it (deduction): "
            f"{_s(e.could_afford_not_carried_deduction)}"
        )
    if h.filters.active:
        lines.insert(1, f"Filters      {filters_text(h.filters)}")
    lines += [f"Warning: {w}" for w in h.warnings]
    lines.append(
        f"{LOW_MARK} low sample: fewer than {MEDIUM_MIN_ROUNDS} rounds or "
        f"{MEDIUM_MIN_MATCHES} matches behind the figure"
    )
    lines.append(
        f"Rounds behind any figure: ophunter rounds --team {h.team_id} --map {h.map_name} "
        "[--pattern ID] (same filters)"
    )
    return lines


def filters_text(f: Filters) -> str:
    parts = []
    if f.since or f.until:
        parts.append(f"{f.since or '…'} → {f.until or '…'}")
    if f.patch:
        parts.append(f"patch {f.patch}")
    if f.roster:
        parts.append(
            f"current roster ({', '.join(f.roster.names)}; latest map {f.roster.as_of}; "
            f"at least {f.roster.min_players} of them)"
        )
    return " · ".join(parts)
