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

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import asdict, dataclass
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
    """``count`` of ``total`` rounds (or events), with the matches behind ``total``."""

    count: int
    total: int
    matches: int
    level: SampleLevel

    def __str__(self) -> str:
        return f"{self.count}/{self.total}"


def share(count: int, denominator: Sequence[Round]) -> Share:
    matches = len({r.game_id for r in denominator})
    return Share(count, len(denominator), matches, sample_level(len(denominator), matches))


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
    """Bought, kept or received (a deduction), over carrier-rounds."""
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


def profile_to_dict(p: Profile) -> dict[str, Any]:
    return asdict(p)


def _date(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, UTC).date().isoformat()


def _top(counter: Counter[str], denominator: Sequence[Round], limit: int) -> tuple[Named, ...]:
    return tuple(Named(name, share(n, denominator)) for name, n in counter.most_common(limit))


def _zones(
    counter: Counter[str], denominator: Sequence[Round], geometry: MapGeometry, limit: int
) -> tuple[Named, ...]:
    return tuple(
        Named(zone, share(n, denominator), geometry.is_outside_site(zone))
        for zone, n in counter.most_common(limit)
    )


def _player(r: Round, player_id: str) -> PlayerRound | None:
    return next((p for p in r.players if p.player_id == player_id), None)


def _carrier_of(r: Round, team_id: str, main_id: str | None) -> PlayerRound | None:
    carriers = operator_carriers(r, team_id)
    return next((p for p in carriers if p.player_id == main_id), carriers[0] if carriers else None)


def _warnings(roster: Counter[str], patches: Sequence[str], op_level: SampleLevel) -> list[str]:
    warnings = []
    if op_level is SampleLevel.LOW:
        warnings.append(
            f"Low sample: fewer than {MEDIUM_MIN_ROUNDS} Operator rounds or "
            f"{MEDIUM_MIN_MATCHES} matches; read it as a hint."
        )
    if len(roster) > ROSTER_SIZE:
        warnings.append(f"Mixed rosters: {len(roster)} players across the sample.")
    majors = {patch.split(".")[0] for patch in patches if patch}
    if len(majors) > 1:
        warnings.append(f"Mixed major patches: {', '.join(sorted(majors))}.")
    return warnings


def _header(
    team_id: str,
    map_name: str,
    defense: Sequence[Round],
    op_rounds: Sequence[Round],
    carriers: dict[tuple[str, int], PlayerRound],
    filters: Filters,
) -> Header:
    latest = max(defense, key=lambda r: r.action_started_at)
    team = latest.team(SIDE)
    names = {p.player_id: p.name for r in defense for p in r.players_of(team_id)}
    roster = Counter(p.player_id for r in defense for p in r.players_of(team_id))
    patches = tuple(sorted({r.patch for r in defense if r.patch}))
    op_share = share(len(op_rounds), defense)
    level = sample_level(len(op_rounds), len({r.game_id for r in op_rounds}))
    main: Carrier | None = None
    by_carrier = Counter(c.player_id for c in carriers.values())
    if by_carrier:
        main_id, held = by_carrier.most_common(1)[0]
        agents = Counter(c.agent for c in carriers.values() if c.player_id == main_id)
        main_rounds = [r for r in op_rounds if carriers[r.game_id, r.number].player_id == main_id]
        main = Carrier(
            main_id,
            names.get(main_id, main_id),
            share(held, op_rounds),
            _top(agents, main_rounds, len(agents)),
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
        operator_rounds=op_share,
        level=level,
        roster=tuple(
            Named(names.get(pid, pid), share(n, defense)) for pid, n in roster.most_common()
        ),
        main_carrier=main,
        warnings=tuple(_warnings(roster, patches, level)),
        filters=filters,
    )


def _opening(
    op_rounds: Sequence[Round],
    carriers: dict[tuple[str, int], PlayerRound],
    geometry: MapGeometry,
) -> tuple[PhaseOpening, ...]:
    by_round: dict[tuple[str, int], dict[str, Presence]] = {}
    for r in op_rounds:
        carrier = carriers[r.game_id, r.number]
        by_round[r.game_id, r.number] = {
            p.phase: p for p in presence(r, carrier.player_id, geometry)
        }
    result = []
    for phase in (p.name for p in phases(op_rounds[0])):
        alive = [r for r in op_rounds if phase in by_round[r.game_id, r.number]]
        if not alive:
            continue
        here = [by_round[r.game_id, r.number][phase] for r in alive]
        holds: Share | None = None
        if phase != OPENING_PHASE:
            both = [r for r in alive if OPENING_PHASE in by_round[r.game_id, r.number]]
            same = sum(
                by_round[r.game_id, r.number][phase].zone
                == by_round[r.game_id, r.number][OPENING_PHASE].zone
                for r in both
            )
            holds = share(same, both)
        result.append(
            PhaseOpening(
                phase=phase,
                zones=_zones(Counter(p.zone for p in here), alive, geometry, TOP_ZONES),
                outside_site=share(sum(p.outside_site for p in here), alive),
                holds_opening_zone=holds,
            )
        )
    return tuple(result)


def _phase_at(r: Round, t: float) -> str:
    for phase in phases(r):
        if phase.start <= t < phase.end:
            return phase.name
    return phases(r)[-1].name


def _first_kill(
    team_id: str,
    op_rounds: Sequence[Round],
    carriers: dict[tuple[str, int], PlayerRound],
    geometry: MapGeometry,
) -> FirstKill:
    outcome: Counter[str] = Counter()
    death_zones: Counter[str] = Counter()
    death_phases: Counter[str] = Counter()
    death_rounds: list[Round] = []
    operator_kills = 0
    rounds_with_kill = 0
    for r in op_rounds:
        carrier = carriers[r.game_id, r.number]
        team_ids = {p.player_id for p in r.players_of(team_id)}
        first = r.first_kill
        if first and first.killer_id in team_ids and first.weapon == OPERATOR:
            outcome["operator_kill"] += 1
        elif first and first.victim_id == carrier.player_id:
            outcome["carrier_dies_first"] += 1
        else:
            outcome["other"] += 1
        kills = [k for k in r.kills if k.killer_id in team_ids and k.weapon == OPERATOR]
        operator_kills += len(kills)
        rounds_with_kill += bool(kills)
        death = next((k for k in r.kills if k.victim_id == carrier.player_id), None)
        if death is None:
            continue
        spot = death.victim_at or position_at(r, carrier.player_id, max(0.0, death.t - 0.5))
        death_rounds.append(r)
        death_zones[geometry.zone(*spot) if spot else "unknown"] += 1
        death_phases[_phase_at(r, death.t)] += 1
    return FirstKill(
        operator_kill=share(outcome["operator_kill"], op_rounds),
        carrier_dies_first=share(outcome["carrier_dies_first"], op_rounds),
        other=share(outcome["other"], op_rounds),
        carrier_deaths=len(death_rounds),
        death_zones=_zones(death_zones, death_rounds, geometry, TOP_ZONES),
        death_phases=tuple(
            Named(p.name, share(death_phases[p.name], death_rounds))
            for p in phases(op_rounds[0])
            if death_phases[p.name]
        ),
        operator_kills=operator_kills,
        rounds_with_operator_kill=share(rounds_with_kill, op_rounds),
    )


def _economy(
    team_id: str,
    defense: Sequence[Round],
    op_rounds: Sequence[Round],
    carriers: dict[tuple[str, int], PlayerRound],
    main_id: str | None,
) -> Economy:
    by_type: dict[RoundType, list[Round]] = {}
    for r in defense:
        by_type.setdefault(round_type(r, team_id), []).append(r)
    op_keys = {(r.game_id, r.number) for r in op_rounds}
    type_shares = tuple(
        Named(kind.value, share(sum((r.game_id, r.number) in op_keys for r in rs), rs))
        for kind in (RoundType.FULL, RoundType.FORCE, RoundType.ECO, RoundType.PISTOL)
        if (rs := by_type.get(kind))
    )
    origins = Counter(
        str(origin)
        for r in op_rounds
        for p in operator_carriers(r, team_id)
        if (origin := operator_origin(p)) is not None
    )
    carrier_rounds = [r for r in op_rounds for _ in operator_carriers(r, team_id)]
    by_key = {(r.game_id, r.number): r for r in defense}
    ended = [r for r in op_rounds if any(p.operator_at_round_end for p in r.players_of(team_id))]
    followed = [r for r in ended if (r.game_id, r.number + 1) in by_key]
    kept = sum(
        any(p.operator_at_buy_start for p in by_key[r.game_id, r.number + 1].players_of(team_id))
        for r in followed
    )
    could_afford: Share | None = None
    if main_id is not None:
        affordable = []
        not_carried = 0
        for r in defense:
            player = _player(r, main_id)
            if r.pistol or player is None:
                continue
            if player.money_at_buy_start >= OPERATOR_PRICE + HEAVY_SHIELD_PRICE:
                affordable.append(r)
                not_carried += not player.operator_after_buy
        could_afford = share(not_carried, affordable)
    return Economy(
        by_round_type=type_shares,
        origin_deduction=_top(origins, carrier_rounds, len(origins)),
        ends_with_operator=share(len(ended), op_rounds),
        has_it_next_round=share(kept, followed),
        could_afford_not_carried_deduction=could_afford,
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
    carriers: dict[tuple[str, int], PlayerRound] = {}
    for r in op_rounds:
        carrier = _carrier_of(r, team_id, main_id)
        if carrier is not None:
            carriers[r.game_id, r.number] = carrier
    header = _header(team_id, geometry.calibration.map_name, defense, op_rounds, carriers, filters)
    if not op_rounds:
        empty = share(0, [])
        return Profile(
            header,
            (),
            FirstKill(empty, empty, empty, 0, (), (), 0, empty),
            _economy(team_id, defense, op_rounds, carriers, main_id),
        )
    return Profile(
        header=header,
        opening=_opening(op_rounds, carriers, geometry),
        first_kill=_first_kill(team_id, op_rounds, carriers, geometry),
        economy=_economy(team_id, defense, op_rounds, carriers, main_id),
    )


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
