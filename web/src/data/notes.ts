import type { CoachNotes, RosterFilter } from "./types";

/** Only Vite's development server has a notes endpoint. A hosted build keeps notes in the browser and sends nothing. */
const HAS_NOTES_ENDPOINT = import.meta.env.DEV;

export type NotesStorage = "server" | "browser";
export interface StoredNotes { notes: CoachNotes; storage: NotesStorage }

const blankNotes = (): CoachNotes => ({ signal: "", response: "", drop: "", updated_at: "" });
const localKey = (team: string, map: string) => `ophunter-notes:${team}:${map}`;

function parseNotes(value: unknown): CoachNotes {
  if (!value || typeof value !== "object") return blankNotes();
  const notes = value as Partial<CoachNotes>;
  return {
    signal: typeof notes.signal === "string" ? notes.signal : "",
    response: typeof notes.response === "string" ? notes.response : "",
    drop: typeof notes.drop === "string" ? notes.drop : "",
    updated_at: typeof notes.updated_at === "string" ? notes.updated_at : "",
  };
}

function endpoint(team: string, map: string, roster: RosterFilter): string {
  return `/api/notes/${encodeURIComponent(team)}/${encodeURIComponent(map)}?roster=${roster}`;
}

function localLoad(team: string, map: string): CoachNotes {
  try {
    const saved = window.localStorage.getItem(localKey(team, map));
    return saved ? parseNotes(JSON.parse(saved)) : blankNotes();
  } catch {
    return blankNotes();
  }
}

function saveInBrowser(team: string, map: string, notes: CoachNotes): StoredNotes {
  try {
    window.localStorage.setItem(localKey(team, map), JSON.stringify(notes));
  } catch {
    throw new Error("Could not save notes in this browser.");
  }
  return { notes, storage: "browser" };
}

export async function loadNotes(team: string, map: string, roster: RosterFilter, fetcher: typeof fetch = fetch, hasEndpoint = HAS_NOTES_ENDPOINT): Promise<StoredNotes> {
  if (!hasEndpoint) return { notes: localLoad(team, map), storage: "browser" };
  try {
    const response = await fetcher(endpoint(team, map, roster));
    if (!response.ok) throw new Error("Notes endpoint unavailable");
    return { notes: parseNotes(await response.json()), storage: "server" };
  } catch {
    return { notes: localLoad(team, map), storage: "browser" };
  }
}

export async function saveNotes(team: string, map: string, roster: RosterFilter, content: Omit<CoachNotes, "updated_at">, fetcher: typeof fetch = fetch, hasEndpoint = HAS_NOTES_ENDPOINT): Promise<StoredNotes> {
  const notes: CoachNotes = { ...content, updated_at: new Date().toISOString() };
  if (!hasEndpoint) return saveInBrowser(team, map, notes);
  try {
    const response = await fetcher(endpoint(team, map, roster), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(notes),
    });
    if (!response.ok) throw new Error("Notes endpoint unavailable");
    const saved = parseNotes(await response.json());
    return { notes: saved, storage: "server" };
  } catch {
    return saveInBrowser(team, map, notes);
  }
}