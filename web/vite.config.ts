import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const root = process.cwd();
const exportDir = resolve(root, process.env.OPHUNTER_EXPORT_DIR ?? "../cache/export/full");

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

export default defineConfig({
  plugins: [localExportFiles(), react(), rejectFullDataInPublic()],
  test: {
    environment: "node",
    restoreMocks: true,
  },
});