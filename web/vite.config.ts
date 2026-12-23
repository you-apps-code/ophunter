import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin, ResolvedConfig } from "vite";
import { defineConfig } from "vitest/config";

const root = process.cwd();
const exportDir = resolve(root, process.env.OPHUNTER_EXPORT_DIR ?? "../cache/export/full");
const cacheDir = resolve(root, process.env.OPHUNTER_CACHE_DIR ?? "../cache");

function localCoachNotes(): Plugin {
  return {
    name: "ophunter-local-coach-notes",
    configureServer(server) {
      server.middlewares.use("/api/notes", (request, response) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        let parts: string[];
        try {
          parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
        } catch {
          response.statusCode = 400;
          response.end("Bad path");
          return;
        }
        const [team, map] = parts;
        const roster = url.searchParams.get("roster") ?? "all";
        const safePart = (value: string | undefined) => Boolean(value && value !== "." && value !== ".." && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(value));
        if (parts.length !== 2 || !safePart(team) || !safePart(map) || !["all", "current"].includes(roster)) {
          response.statusCode = 400;
          response.end("Invalid notes key");
          return;
        }
        const notesRoot = resolve(cacheDir, "notes");
        const directory = resolve(notesRoot, team!, map!);
        const file = resolve(directory, `${roster}.json`);
        if (!directory.startsWith(`${notesRoot}${sep}`) || !file.startsWith(`${directory}${sep}`)) {
          response.statusCode = 403;
          response.end("Forbidden");
          return;
        }
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        if (request.method === "GET") {
          response.end(existsSync(file) ? readFileSync(file, "utf8") : JSON.stringify({ signal: "", response: "", drop: "", updated_at: "" }));
          return;
        }
        if (request.method !== "PUT") {
          response.statusCode = 405;
          response.setHeader("Allow", "GET, PUT");
          response.end("Method not allowed");
          return;
        }
        let body = "";
        let tooLarge = false;
        request.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
          if (body.length > 16_384) tooLarge = true;
        });
        request.on("end", () => {
          if (tooLarge) {
            response.statusCode = 413;
            response.end("Notes are too large");
            return;
          }
          try {
            const value = JSON.parse(body) as Record<string, unknown>;
            const noteText = (key: string) => typeof value[key] === "string" && (value[key] as string).length <= 5000 ? value[key] as string : "";
            const notes = { signal: noteText("signal"), response: noteText("response"), drop: noteText("drop"), updated_at: new Date().toISOString() };
            mkdirSync(directory, { recursive: true });
            writeFileSync(file, JSON.stringify(notes, null, 2), "utf8");
            response.end(JSON.stringify(notes));
          } catch {
            response.statusCode = 400;
            response.end("Invalid notes document");
          }
        });
      });
    },
  };
}

function localExportFiles(): Plugin {
  return {
    name: "ophunter-local-export",
    configureServer(server) {
      server.middlewares.use("/data", (request, response) => {
        let relativePath: string;
        try {
          relativePath = decodeURIComponent((request.url ?? "/").split("?", 1)[0]);
        } catch {
          response.statusCode = 400;
          response.end("Bad path");
          return;
        }
        const file = resolve(exportDir, `.${relativePath}`);
        if (file !== exportDir && !file.startsWith(`${exportDir}${sep}`)) {
          response.statusCode = 403;
          response.end("Forbidden");
          return;
        }
        if (!existsSync(file) || !statSync(file).isFile()) {
          response.statusCode = 404;
          response.end("Not found");
          return;
        }
        response.setHeader(
          "Content-Type",
          extname(file) === ".json" ? "application/json; charset=utf-8" : "image/png",
        );
        createReadStream(file).pipe(response);
      });
    },
  };
}

function rejectFullDataInPublic(): Plugin {
  return {
    name: "ophunter-reject-full-data-in-public",
    buildStart() {
      const manifestPath = resolve(root, "public/data/manifest.json");
      if (!existsSync(manifestPath)) return;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { mode?: string };
      if (manifest.mode === "full") {
        throw new Error("Full GRID-derived exports must never be placed under web/public/data.");
      }
    },
  };
}

/** `pnpm build:demo` only: adds the allowlisted demo export to a site written in the ignored cache folder. */
function demoData(): Plugin {
  const demoDir = resolve(cacheDir, "export/demo");
  let config: ResolvedConfig;
  return {
    name: "ophunter-demo-data",
    apply: (_config, { command, mode }) => command === "build" && mode === "demo",
    configResolved(resolved) { config = resolved; },
    buildStart() {
      const manifestPath = resolve(demoDir, "manifest.json");
      if (!existsSync(manifestPath)) throw new Error("No demo export. Run `ophunter export --demo --allowlist FILE` first.");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { mode?: string };
      if (manifest.mode !== "demo") throw new Error("Only an allowlisted demo export can be part of a public site.");
      const outDir = resolve(config.root, config.build.outDir);
      if (!outDir.startsWith(`${cacheDir}${sep}`)) throw new Error("The demo site must be written inside the ignored cache folder.");
    },
    // Not closeBundle: that one also runs after a refused build.
    writeBundle() {
      cpSync(demoDir, resolve(config.root, config.build.outDir, "data"), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [localExportFiles(), localCoachNotes(), react(), rejectFullDataInPublic(), demoData()],
  test: {
    environment: "node",
    restoreMocks: true,
  },
});