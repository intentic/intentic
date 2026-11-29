import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineDescriptor, pruneOpencodeBuilds } from "./engine-descriptors.js";

// npm fetches every build of @opencode/cli for the OS and CPU; only the one its postinstall linked into the CLI stays.
test("an OpenCode install keeps its linked binary and drops the platform builds beside it", async () => {
    const scope = join(mkdtempSync(join(tmpdir(), "opencode-prune-")), "node_modules", "@opencode");
    for (const dir of ["cli/bin", "cli-linux-x64/bin", "cli-linux-x64-musl/bin", "client", "cli/node_modules/@opencode/cli-linux-x64-baseline"]) {
        mkdirSync(join(scope, dir), { recursive: true });
    }
    writeFileSync(join(scope, "cli", "bin", "opencode.exe"), "binary");
    await pruneOpencodeBuilds(scope);
    expect(readdirSync(scope).toSorted()).toEqual(["cli", "client"]);
    expect(readdirSync(join(scope, "cli", "node_modules", "@opencode"))).toEqual([]);
    expect(existsSync(join(scope, "cli", "bin", "opencode.exe"))).toBe(true);
});

test("an OpenCode install whose binary never got linked is left whole, for verify to judge", async () => {
    const scope = join(mkdtempSync(join(tmpdir(), "opencode-prune-")), "node_modules", "@opencode");
    mkdirSync(join(scope, "cli-linux-x64", "bin"), { recursive: true });
    mkdirSync(join(scope, "cli"), { recursive: true });
    await pruneOpencodeBuilds(scope);
    expect(readdirSync(scope).toSorted()).toEqual(["cli", "cli-linux-x64"]);
});

// A Cursor store copy, its manifest pointing at an ESM entry whose body is `source`.
const cursorCopy = (source: string): string => {
    const prefix = mkdtempSync(join(tmpdir(), "cursor-verify-"));
    const sdk = join(prefix, "node_modules", "@cursor", "sdk");
    mkdirSync(sdk, { recursive: true });
    writeFileSync(join(sdk, "package.json"), JSON.stringify({ name: "@cursor/sdk", version: "1.0.0", exports: { ".": { import: "./index.mjs" } } }));
    writeFileSync(join(sdk, "index.mjs"), source);
    return prefix;
};

// The check imports the copy in a child process, so whatever it reports, the daemon itself never loaded the module.
test("verifying an in-process engine reads its exports from a child, never loading the module here", async () => {
    const cursor = engineDescriptor("cursor");
    const marker = `__cursorVerified${process.pid}`;
    expect(await cursor.verify(cursorCopy(`globalThis.${marker} = true; export class Cursor {} setInterval(() => {}, 1000);`))).toBeUndefined();
    expect(marker in globalThis).toBe(false);
    expect(await cursor.verify(cursorCopy("export const Other = 1;"))).toMatch(/does not export Cursor$/);
    expect(await cursor.verify(cursorCopy('throw new Error("broken build");'))).toMatch(/could not be imported: broken build$/);
});
