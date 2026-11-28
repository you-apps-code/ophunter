"""Client for the community VALORANT API (valorant-api.com): map metadata and minimap images.

The minimaps are Riot Games assets, used under Riot's "Legal Jibber Jabber" fan policy. They are
downloaded into the ignored cache folder and never committed.
"""

import json
import urllib.request
from collections.abc import Mapping
from pathlib import Path
from typing import Any

MAPS_URL = "https://valorant-api.com/v1/maps"
USER_AGENT = "ophunter (hackathon project)"
TIMEOUT_SECONDS = 30


class MapNotFoundError(LookupError):
    """The API has no map with that name."""


def _get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        body: bytes = response.read()
        return body


def fetch_map_entries() -> list[dict[str, Any]]:
    """All map entries from the API."""
    payload = json.loads(_get(MAPS_URL))
    entries: list[dict[str, Any]] = payload["data"]
    return entries


def find_map(entries: list[dict[str, Any]], map_name: str) -> Mapping[str, Any]:
    """The entry whose display name matches a GRID map name (``lotus`` matches ``Lotus``)."""
    for entry in entries:
        if str(entry.get("displayName", "")).lower() == map_name.lower() and entry.get(
            "xMultiplier"
        ):
            return entry
    raise MapNotFoundError(f"no map named {map_name!r} with calibration data")


def download_minimap(entry: Mapping[str, Any], destination: Path) -> int:
    """Download the map's minimap image; returns its size in bytes."""
    data = _get(str(entry["displayIcon"]))
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)
    return len(data)
