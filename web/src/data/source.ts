import type {
  DataSource,
  EvidenceResult,
  Manifest,
  MapDocument,
  ProfileFilters,
  ReliabilityDocument,
  Replay,
  SelectedProfile,
  TeamMapDocument,
  TeamSummary,
} from "./types";
import { combinationKey, replayRoundKey } from "./types";

const DATA_ROOT = "/data";

export class MissingDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingDataError";
  }
}

export class DataRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataRequestError";
  }
}

export function createDataSource(fetcher: typeof fetch = fetch): DataSource {
  const cache = new Map<string, Promise<unknown>>();

  async function readJson<T>(path: string): Promise<T> {
    const url = `${DATA_ROOT}/${path}`;
    let responsePromise = cache.get(url);
    if (!responsePromise) {
      responsePromise = fetcher(url).then((response) => {
        if (response.status === 404) throw new MissingDataError(`No exported data at ${path}`);
        if (!response.ok) throw new DataRequestError(`Could not load ${path} (${response.status})`);
        // Static hosts answer unknown paths of a single-page app with index.html and a 200.
        if (response.headers.get("content-type")?.includes("text/html")) throw new MissingDataError(`No exported data at ${path}`);
        return response.json() as Promise<unknown>;
      });
      cache.set(url, responsePromise);
    }
    try {
      return (await responsePromise) as T;
    } catch (error) {
      cache.delete(url);
      throw error;
    }
  }

  async function getTeamDocument(team: string, map: string): Promise<TeamMapDocument> {
    const teams = await readJson<TeamSummary[]>("teams.json");
    const entry = teams.find((item) => item.team_id === team && item.map_name === map);
    if (!entry) throw new MissingDataError(`No profile for ${team} on ${map}`);
    return readJson<TeamMapDocument>(entry.path);
  }

  async function getProfile(
    team: string,
    map: string,
    filters: ProfileFilters,
  ): Promise<SelectedProfile> {
    const document = await getTeamDocument(team, map);
    const key = combinationKey(filters);
    const combination = document.combinations[key];
    if (!combination) throw new MissingDataError(`No exported combination for ${key}`);
    return { document, combination };
  }

  return {
    async getManifest() {
      return readJson<Manifest>("manifest.json");
    },
    async getReliability() {
      const manifest = await readJson<Manifest>("manifest.json");
      if (!manifest.reliability_path) return null;
      try {
        return await readJson<ReliabilityDocument>(manifest.reliability_path);
      } catch (error) {
        if (error instanceof MissingDataError) return null;
        throw error;
      }
    },
    async getTeams() {
      const manifest = await readJson<Manifest>("manifest.json");
      return readJson<TeamSummary[]>(manifest.teams_path);
    },
    async getMap(mapName: string): Promise<MapDocument> {
      const manifest = await readJson<Manifest>("manifest.json");
      const entry = manifest.maps[mapName];
      if (!entry) throw new MissingDataError(`No map ${mapName} in this export`);
      return readJson<MapDocument>(entry.path);
    },
    getProfile,
    async getEvidence(team, map, filters, pattern): Promise<EvidenceResult> {
      const selected = await getProfile(team, map, filters);
      const evidence = selected.combination.evidence[pattern];
      if (!evidence) throw new MissingDataError(`No evidence for pattern ${pattern}`);
      const matched = new Set(evidence.matched);
      return {
        label: evidence.label,
        share: evidence.share,
        rounds: evidence.rounds.map((rowIndex) => {
          const row = selected.document.rows[rowIndex];
          if (!row) throw new DataRequestError(`Evidence refers to missing row ${rowIndex}`);
          return { row, matched: matched.has(rowIndex) };
        }),
      };
    },
    async getReplay(team, map, filters, pattern, kind, index): Promise<Replay> {
      const selected = await getProfile(team, map, filters);
      const path = selected.combination.replays[pattern]?.[kind][index];
      if (!path) throw new MissingDataError(`No ${kind} replay example for ${pattern}`);
      return readJson<Replay>(path);
    },
    async getRoundReplay(team, map, filters, gameId, round): Promise<Replay> {
      const selected = await getProfile(team, map, filters);
      const key = replayRoundKey(gameId, round);
      const path = selected.combination.round_replays[key] ?? Object.values(selected.combination.replays)
        .flatMap((references) => [...references.matches, ...references.exceptions])
        .find((reference) => {
          const file = reference.split("/").at(-1);
          const match = file?.match(/^(.+)-(\d+)\.json$/);
          return match && replayRoundKey(match[1], Number(match[2])) === key;
        });
      if (!path) throw new MissingDataError(`No replay exported for ${key}`);
      return readJson<Replay>(path);
    },
  };
}

export const dataSource = createDataSource();