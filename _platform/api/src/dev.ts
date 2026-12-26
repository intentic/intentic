// What `pnpm dev` runs in place of main.ts: the same platform, after making sure the database client is the one this
// checkout's schema describes. Nothing else in dev builds it, and a checkout moves under a running dev server: with the
// client of the day before, every read of a new table answered 500 for two days (2026-12-26). Everything else the api
// imports of the workspace it reads as source (`--conditions=@intentic/src` in package.json), as the editor's dev does.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
// Its path. Imported rather than spelled, so bun's --watch starts this again when the schema changes.
import SCHEMA from "../../prisma/schema.prisma" with { type: "file" };

const PRISMA = fileURLToPath(new URL(`../../prisma/`, import.meta.url));

const writtenAt = (file: string): number => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

const run = (script: string): void => {
    const { status } = spawnSync(`pnpm`, [`run`, script], { cwd: PRISMA, stdio: `inherit` });
    if (status !== 0) {
        throw new Error(`@intentic/prisma ${script} failed (exit ${status}); the platform starts once it passes`);
    }
};

if (writtenAt(`${PRISMA}dist/client.js`) <= writtenAt(SCHEMA)) {
    run(`build`);
    run(`migrate:deploy`);
}
await import(`./main.js`);
