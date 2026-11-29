"""Economy deductions from round facts. Everything here is a deduction and is labelled as such."""

from enum import StrEnum

from ophunter.rounds import PlayerRound, Round

OPERATOR_PRICE = 4700
HEAVY_SHIELD_PRICE = 1000

# Cut-offs on the team's equipment value after the buy (sum of five players), set from the
# distribution on Lotus (2026-11-28, 6,851 rounds): few teams between 5,000 and 7,500, a wide
# band of partial buys up to about 20,000 and most rounds between 20,000 and 30,000.
ECO_MAX_TEAM_LOADOUT = 7_500
FORCE_MAX_TEAM_LOADOUT = 19_999


class OperatorOrigin(StrEnum):
    """How a player came to hold the Operator after the buy phase (a deduction)."""

    KEPT = "kept"
    """They already had it when the buy phase started."""
    BOUGHT = "bought"
    """They did not have it and had enough money to buy it."""
    RECEIVED = "received"
    """They did not have it and lacked the money: most likely a teammate bought it for them."""


class RoundType(StrEnum):
    PISTOL = "pistol"
    ECO = "eco"
    FORCE = "force"
    FULL = "full"


def operator_origin(player: PlayerRound) -> OperatorOrigin | None:
    """Origin of the player's Operator after the buy, or ``None`` if they do not hold one."""
    if not player.operator_after_buy:
        return None
    if player.operator_at_buy_start:
        return OperatorOrigin.KEPT
    if player.money_at_buy_start >= OPERATOR_PRICE:
        return OperatorOrigin.BOUGHT
    return OperatorOrigin.RECEIVED


def round_type(r: Round, team_id: str) -> RoundType:
    """Economic type of the round for one team, from its equipment value after the buy."""
    if r.pistol:
        return RoundType.PISTOL
    loadout = sum(p.loadout_value for p in r.players_of(team_id))
    if loadout <= ECO_MAX_TEAM_LOADOUT:
        return RoundType.ECO
    if loadout <= FORCE_MAX_TEAM_LOADOUT:
        return RoundType.FORCE
    return RoundType.FULL


def operator_carriers(r: Round, team_id: str) -> tuple[PlayerRound, ...]:
    """Players of the team holding the Operator when the action starts."""
    return tuple(p for p in r.players_of(team_id) if p.operator_after_buy)
