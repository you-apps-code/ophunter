"""Round engine: turns a GRID series feed into typed rounds.

A round runs from ``round-started-freezetime`` (buy phase starts) through ``round-ended-freezetime``
(action starts) to ``game-ended-round``. Times inside a round are seconds since the action started.
Only facts from the feed are stored here; deductions (bought or kept, round type) live in
``economy``.
"""

from collections.abc import Iterable, Iterator
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any

from ophunter.grid_feed import GameRef, JsonObject, current_game, iter_envelopes, timestamp

OPERATOR = "operator"

type Point = tuple[float, float]


@dataclass(frozen=True, slots=True)
class PlayerRound:
    """One player in one round: who they are and what they had."""

    player_id: str
    name: str
    team_id: str
    agent: str
    money_at_buy_start: int
    loadout_value: int
    """Value of the equipment after the buy phase."""
    operator_at_buy_start: bool
    operator_after_buy: bool
    operator_at_round_end: bool


@dataclass(frozen=True, slots=True)
class TeamRound:
    team_id: str
    name: str
    side: str
    """``attacker`` or ``defender``."""


@dataclass(frozen=True, slots=True)
class Kill:
    t: float
    killer_id: str
    victim_id: str
    weapon: str
    killer_at: Point | None
    victim_at: Point | None


@dataclass(frozen=True, slots=True)
class Hit:
    """Damage dealt with the Operator."""

    t: float
    attacker_id: str
    victim_id: str
    attacker_at: Point | None


@dataclass(frozen=True, slots=True)
class AbilityUse:
    t: float
    player_id: str
    ability: str


@dataclass(frozen=True, slots=True)
class Track:
    """Positions of one player while alive, only when they change (about once per second)."""

    player_id: str
    samples: tuple[tuple[float, float, float], ...]
    """(t, x, y)."""


@dataclass(frozen=True, slots=True)
class Round:
    series_id: str
    game_id: str
    map_name: str
    patch: str
    number: int
    action_started_at: float
    """Seconds since the epoch when the buy phase ended."""
    duration: float
    teams: tuple[TeamRound, ...]
    players: tuple[PlayerRound, ...]
    winner_team_id: str | None
    plant_t: float | None
    kills: tuple[Kill, ...]
    operator_hits: tuple[Hit, ...]
    abilities: tuple[AbilityUse, ...]
    tracks: tuple[Track, ...]
    pistol: bool = False
    """First round of the map or first round after the sides switch (not in overtime)."""
    planter_id: str | None = None

    def team(self, side: str) -> TeamRound | None:
        return next((t for t in self.teams if t.side == side), None)

    def players_of(self, team_id: str) -> tuple[PlayerRound, ...]:
        return tuple(p for p in self.players if p.team_id == team_id)

    @property
    def first_kill(self) -> Kill | None:
        return self.kills[0] if self.kills else None


def _position(player_state: JsonObject | None) -> Point | None:
    pos = ((player_state or {}).get("game") or {}).get("position")
    if isinstance(pos, dict):
        return float(pos["x"]), float(pos["y"])
    return None


def _has_operator(player: JsonObject) -> bool:
    items = (player.get("inventory") or {}).get("items") or []
    return any(item.get("id") == OPERATOR for item in items)


def _agent(player: JsonObject) -> str:
    character = player.get("character")
    if isinstance(character, dict):
        return str(character.get("id") or character.get("name") or "")
    return str(character or "")


@dataclass
class _Builder:
    """Mutable state for the round being read."""

    game: GameRef
    number: int
    buy_start: dict[str, JsonObject]
    action_started_at: float | None = None
    after_buy: dict[str, JsonObject] = field(default_factory=dict)
    at_end: dict[str, JsonObject] = field(default_factory=dict)
    teams: list[TeamRound] = field(default_factory=list)
    team_of: dict[str, str] = field(default_factory=dict)
    winner: str | None = None
    plant_t: float | None = None
    planter_id: str | None = None
    ended_t: float | None = None
    kills: list[Kill] = field(default_factory=list)
    hits: list[Hit] = field(default_factory=list)
    abilities: list[AbilityUse] = field(default_factory=list)
    samples: dict[str, list[tuple[float, float, float]]] = field(default_factory=dict)
    dead: set[str] = field(default_factory=set)

    def rel(self, t: float) -> float:
        return round(t - (self.action_started_at or t), 3)

    def build(self) -> Round | None:
        if self.action_started_at is None or not self.after_buy:
            return None
        players = []
        for pid, p in self.after_buy.items():
            start = self.buy_start.get(pid, {})
            players.append(
                PlayerRound(
                    player_id=pid,
                    name=str(p.get("name") or ""),
                    team_id=self.team_of.get(pid, ""),
                    agent=_agent(p),
                    money_at_buy_start=int(start.get("money") or 0),
                    loadout_value=int(p.get("loadoutValue") or 0),
                    operator_at_buy_start=_has_operator(start),
                    operator_after_buy=_has_operator(p),
                    operator_at_round_end=_has_operator(self.at_end.get(pid, {})),
                )
            )
        duration = self.rel(self.ended_t) if self.ended_t is not None else 0.0
        return Round(
            series_id=self.game.series_id,
            game_id=self.game.game_id,
            map_name=self.game.map_name,
            patch=self.game.patch,
            number=self.number,
            action_started_at=self.action_started_at,
            duration=duration,
            teams=tuple(self.teams),
            players=tuple(players),
            winner_team_id=self.winner,
            plant_t=self.plant_t,
            kills=tuple(self.kills),
            operator_hits=tuple(self.hits),
            abilities=tuple(self.abilities),
            tracks=tuple(Track(pid, tuple(s)) for pid, s in self.samples.items()),
            planter_id=self.planter_id,
        )


def _players_by_id(game: JsonObject) -> dict[str, JsonObject]:
    return {p["id"]: p for t in game.get("teams", []) for p in t.get("players", []) if "id" in p}


def _target_round(event: JsonObject) -> int:
    """Number of the round an event targets (``round-12`` -> 12); 0 if unknown."""
    target_id = str((event.get("target") or {}).get("id") or "")
    suffix = target_id.rsplit("-", 1)[-1]
    return int(suffix) if suffix.isdigit() else 0


def _round_number(game: JsonObject) -> int:
    segments = game.get("segments") or []
    return int(segments[-1].get("sequenceNumber") or 0) if segments else 0


def _record_positions(builder: _Builder, game: JsonObject, t: float) -> None:
    rel = builder.rel(t)
    for pid, player in _players_by_id(game).items():
        pos = player.get("position")
        if pid in builder.dead or not isinstance(pos, dict):
            continue
        sample = (rel, float(pos["x"]), float(pos["y"]))
        track = builder.samples.setdefault(pid, [])
        if not track or track[-1][1:] != sample[1:]:
            track.append(sample)


def _on_event(builder: _Builder, event: JsonObject, game: JsonObject, t: float) -> None:
    kind = event["type"]
    actor: JsonObject = event.get("actor") or {}
    target: JsonObject = event.get("target") or {}
    if kind == "player-killed-player":
        delta = (actor.get("stateDelta") or {}).get("round") or {}
        weapons = list((delta.get("weaponKills") or {}).keys())
        builder.kills.append(
            Kill(
                t=builder.rel(t),
                killer_id=str(actor.get("id")),
                victim_id=str(target.get("id")),
                weapon=weapons[0] if weapons else "unknown",
                killer_at=_position(actor.get("state")),
                victim_at=_position(target.get("state")),
            )
        )
    elif kind == "player-damaged-player":
        delta = (actor.get("stateDelta") or {}).get("round") or {}
        sources = delta.get("damageDealtSources") or []
        if any((s.get("source") or {}).get("name") == OPERATOR for s in sources):
            attacker_id = str(actor.get("id"))
            at = _position(actor.get("state"))
            if at is None:
                pos = _players_by_id(game).get(attacker_id, {}).get("position")
                at = (float(pos["x"]), float(pos["y"])) if isinstance(pos, dict) else None
            builder.hits.append(Hit(builder.rel(t), attacker_id, str(target.get("id")), at))
    elif kind == "player-used-ability":
        builder.abilities.append(
            AbilityUse(builder.rel(t), str(actor.get("id")), str(target.get("id")))
        )
    elif kind == "player-completed-plantBomb" and builder.plant_t is None:
        builder.plant_t = builder.rel(t)
        builder.planter_id = str(actor["id"]) if actor.get("id") else None
    elif kind == "team-won-round":
        builder.winner = str(actor.get("id"))
    _record_positions(builder, game, t)
    if kind == "player-killed-player":
        builder.dead.add(str(target.get("id")))


def parse_rounds(path: Path, games: Iterable[GameRef]) -> list[Round]:
    """All rounds of the given games in one series feed, in order.

    Games rolled back by ``series-!started-game`` (restarted maps) are dropped, and so are rounds
    rolled back by ``game-!started-round`` (a round undone and replayed): only the last attempt of
    each round is kept. Rounds without a winner are dropped too: GRID numbers some "ghost" rounds
    (no kills, no winner) that the official score does not count.
    """
    wanted = {g.game_id: g for g in games}
    rounds: list[Round] = []
    rolled_back: set[str] = set()
    builder: _Builder | None = None
    for envelope in iter_envelopes(path):
        t = timestamp(envelope["occurredAt"])
        for event in envelope["events"]:
            kind = event["type"]
            if kind == "series-!started-game":
                rolled_back.add(str((event.get("target") or {}).get("id")))
                continue
            game = current_game(event)
            if game is None or game.get("id") not in wanted:
                continue
            if kind == "game-!started-round":
                undone = _target_round(event)
                rounds = [r for r in rounds if r.game_id != game["id"] or r.number < undone]
                same_game = builder is not None and builder.game.game_id == game["id"]
                if same_game and builder is not None and builder.number >= undone:
                    builder = None
                continue
            full = bool(event.get("includesFullState"))
            if kind == "round-started-freezetime" and full:
                if builder is not None and (done := builder.build()) is not None:
                    rounds.append(done)
                builder = _Builder(wanted[game["id"]], _round_number(game), _players_by_id(game))
            elif builder is None or builder.game.game_id != game.get("id"):
                continue
            elif kind == "round-ended-freezetime" and full:
                builder.action_started_at = t
                builder.after_buy = _players_by_id(game)
                builder.teams = [
                    TeamRound(str(team["id"]), str(team.get("name") or ""), str(team.get("side")))
                    for team in game.get("teams", [])
                ]
                builder.team_of = {
                    p["id"]: str(team["id"])
                    for team in game.get("teams", [])
                    for p in team.get("players", [])
                }
                _record_positions(builder, game, t)
            elif builder.action_started_at is not None and builder.ended_t is None:
                if kind == "game-ended-round" and full:
                    builder.at_end = _players_by_id(game)
                    builder.ended_t = t
                else:
                    _on_event(builder, event, game, t)
    if builder is not None and (done := builder.build()) is not None:
        rounds.append(done)
    last_attempt = {(r.game_id, r.number): r for r in rounds}
    kept = [
        r
        for r in last_attempt.values()
        if r.game_id not in rolled_back and r.winner_team_id is not None
    ]
    return _mark_pistols(kept)


REGULATION_ROUNDS = 24


def _sides(r: Round) -> frozenset[tuple[str, str]]:
    return frozenset((t.team_id, t.side) for t in r.teams)


def _mark_pistols(rounds: list[Round]) -> list[Round]:
    """Flag the first round of each map and the first round after the sides switch."""
    marked: list[Round] = []
    previous: Round | None = None
    played = 0
    for r in rounds:
        new_game = previous is None or previous.game_id != r.game_id
        played = 1 if new_game else played + 1
        switched = previous is not None and not new_game and _sides(previous) != _sides(r)
        pistol = new_game or (switched and played <= REGULATION_ROUNDS)
        marked.append(replace(r, pistol=pistol))
        previous = r
    return marked


def round_to_dict(r: Round) -> dict[str, Any]:
    return asdict(r)


def _point(value: Any) -> Point | None:
    return (float(value[0]), float(value[1])) if value else None


def round_from_dict(d: dict[str, Any]) -> Round:
    return Round(
        series_id=d["series_id"],
        game_id=d["game_id"],
        map_name=d["map_name"],
        patch=d["patch"],
        number=d["number"],
        action_started_at=d["action_started_at"],
        duration=d["duration"],
        teams=tuple(TeamRound(**t) for t in d["teams"]),
        players=tuple(PlayerRound(**p) for p in d["players"]),
        winner_team_id=d["winner_team_id"],
        plant_t=d["plant_t"],
        kills=tuple(
            Kill(
                k["t"],
                k["killer_id"],
                k["victim_id"],
                k["weapon"],
                _point(k["killer_at"]),
                _point(k["victim_at"]),
            )
            for k in d["kills"]
        ),
        operator_hits=tuple(
            Hit(h["t"], h["attacker_id"], h["victim_id"], _point(h["attacker_at"]))
            for h in d["operator_hits"]
        ),
        abilities=tuple(AbilityUse(**a) for a in d["abilities"]),
        tracks=tuple(
            Track(tr["player_id"], tuple((s[0], s[1], s[2]) for s in tr["samples"]))
            for tr in d["tracks"]
        ),
        pistol=bool(d.get("pistol", False)),
        planter_id=d.get("planter_id"),
    )


def iter_rounds_of_side(rounds: Iterable[Round], team_id: str, side: str) -> Iterator[Round]:
    """Rounds where ``team_id`` played ``side``."""
    for r in rounds:
        if any(t.team_id == team_id and t.side == side for t in r.teams):
            yield r
