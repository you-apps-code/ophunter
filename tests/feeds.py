"""Builder for invented GRID-shaped feeds with rounds. Never real GRID data.

One game ``g-1`` on ``testmap``: team ``t-def`` (players d1-d5) defends and ``t-att`` (a1-a5)
attacks. Times are seconds from 2026-01-01T00:00:00Z.
"""

import json
from compression import zstd
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from ophunter.grid_feed import GameRef

GAME = GameRef("1000001", "g-1", "testmap", True, "99.01", "2026-01-01T00:00:00Z")
BASE = datetime(2026, 1, 1, tzinfo=UTC)
DEFENDERS = [f"d{i}" for i in range(1, 6)]
ATTACKERS = [f"a{i}" for i in range(1, 6)]


def at(seconds: float) -> str:
    return (BASE + timedelta(seconds=seconds)).isoformat().replace("+00:00", "Z")


class FeedBuilder:
    """Accumulates envelopes; every player keeps a position, inventory and money."""

    def __init__(self) -> None:
        self.envelopes: list[tuple[str, list[dict[str, Any]]]] = []
        self.round = 0
        self.positions: dict[str, tuple[float, float]] = {
            pid: (float(i * 100), 0.0) for i, pid in enumerate(DEFENDERS + ATTACKERS)
        }
        self.inventory: dict[str, list[str]] = {pid: ["classic"] for pid in self.positions}
        self.money: dict[str, int] = {pid: 800 for pid in self.positions}
        self.loadout: dict[str, int] = {pid: 0 for pid in self.positions}
        self.sides_swapped = False

    def _player(self, pid: str) -> dict[str, Any]:
        x, y = self.positions[pid]
        return {
            "id": pid,
            "name": pid.upper(),
            "character": {"id": "jett" if pid == "d1" else "sage", "name": "agent"},
            "money": self.money[pid],
            "loadoutValue": self.loadout[pid],
            "position": {"x": x, "y": y},
            "inventory": {"items": [{"id": w} for w in self.inventory[pid]]},
        }

    def _game(self) -> dict[str, Any]:
        def team(tid: str, side: str, players: list[str]) -> dict[str, Any]:
            return {
                "id": tid,
                "name": tid.upper(),
                "side": side,
                "players": [self._player(p) for p in players],
            }

        return {
            "id": GAME.game_id,
            "segments": [{"id": f"round-{self.round}", "sequenceNumber": self.round}],
            "teams": [
                team("t-def", "attacker" if self.sides_swapped else "defender", DEFENDERS),
                team("t-att", "defender" if self.sides_swapped else "attacker", ATTACKERS),
            ],
        }

    def emit(self, t: float, kind: str, full: bool = False, **extra: Any) -> None:
        event = {
            "id": f"e{len(self.envelopes)}",
            "type": kind,
            "includesFullState": full,
            "seriesState": {"games": [self._game()]},
            **extra,
        }
        self.envelopes.append((at(t), [event]))

    def start_round(self, t: float) -> None:
        self.round += 1
        self.emit(
            t, "game-started-round", True, target={"type": "round", "id": f"round-{self.round}"}
        )
        self.emit(t, "round-started-freezetime", True)

    def end_buy(self, t: float) -> None:
        self.emit(t, "round-ended-freezetime", True)

    def move(self, t: float, pid: str, x: float, y: float) -> None:
        self.positions[pid] = (x, y)
        self.emit(t, "game-set-gameClock")

    def kill(self, t: float, killer: str, victim: str, weapon: str) -> None:
        kx, ky = self.positions[killer]
        vx, vy = self.positions[victim]
        self.emit(
            t,
            "player-killed-player",
            actor={
                "id": killer,
                "stateDelta": {"round": {"weaponKills": {weapon: 1}}},
                "state": {"game": {"position": {"x": kx, "y": ky}}},
            },
            target={"id": victim, "state": {"game": {"position": {"x": vx, "y": vy}}}},
        )

    def hit(self, t: float, attacker: str, victim: str, weapon: str) -> None:
        self.emit(
            t,
            "player-damaged-player",
            actor={
                "id": attacker,
                "stateDelta": {"round": {"damageDealtSources": [{"source": {"name": weapon}}]}},
            },
            target={"id": victim},
        )

    def plant(self, t: float, pid: str) -> None:
        self.emit(t, "player-completed-plantBomb", True, actor={"id": pid})

    def win(self, t: float, team_id: str) -> None:
        self.emit(t, "team-won-round", actor={"id": team_id})
        self.emit(t + 5, "game-ended-round", True)

    def undo_round(self, t: float, number: int) -> None:
        self.emit(t, "game-!started-round", target={"type": "round", "id": f"round-{number}"})
        self.round = number - 1

    def write(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with zstd.open(path, "wt", encoding="utf-8") as handle:
            for number, (when, events) in enumerate(self.envelopes, 1):
                envelope = {"occurredAt": when, "sequenceNumber": number, "events": events}
                handle.write(json.dumps(envelope) + "\n")
