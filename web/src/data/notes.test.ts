import { describe, expect, it, vi } from "vitest";
import { loadNotes, saveNotes } from "./notes";

describe("coach notes storage", () => {
  it("loads and saves notes through the local development endpoint", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ signal: "Signal", response: "Response", drop: "Drop", updated_at: "2026-01-01T00:00:00Z" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ signal: "Updated", response: "Response", drop: "Drop", updated_at: "2026-01-02T00:00:00Z" }), { status: 200 }));
    expect((await loadNotes("team-1", "Lotus", "current", fetcher)).notes.signal).toBe("Signal");
    expect(fetcher.mock.calls[0][0]).toBe("/api/notes/team-1/Lotus?roster=current");
    const saved = await saveNotes("team-1", "Lotus", "current", { signal: "Updated", response: "Response", drop: "Drop" }, fetcher);
    expect(saved.storage).toBe("server");
    expect(fetcher.mock.calls[1][1]?.method).toBe("PUT");
  });

  it("falls back to localStorage when the endpoint is unavailable", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
    const failed = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const saved = await saveNotes("team-1", "Lotus", "all", { signal: "A", response: "B", drop: "C" }, failed);
    expect(saved.storage).toBe("browser");
    expect((await loadNotes("team-1", "Lotus", "all", failed)).notes).toMatchObject({ signal: "A", response: "B", drop: "C" });
    vi.unstubAllGlobals();
  });

  it("never sends notes over the network without the development endpoint", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
    const fetcher = vi.fn<typeof fetch>();
    expect((await saveNotes("team-1", "Lotus", "all", { signal: "A", response: "B", drop: "C" }, fetcher, false)).storage).toBe("browser");
    expect((await loadNotes("team-1", "Lotus", "all", fetcher, false)).notes).toMatchObject({ signal: "A", response: "B", drop: "C" });
    expect(fetcher).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
