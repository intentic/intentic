import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { REPLAY_ENV } from "./index.js";

// Reads the source of `ic sandbox connect` and pins its env keys against the contract's replay allowlist, the one place
// the two languages must agree.
const source = (path: string): string => readFileSync(join(repoRoot(import.meta.url), path), "utf8");

// The env pairs `ic` frames for `sandbox run-command`: the ("KEY", value) tuples of the first list each source makes of
// them, including the ones broken over several lines. The Rust `ic` is the one Intel Macs still get.
const keysOf = (text: string, list: RegExp): Set<string> =>
    new Set([...(list.exec(text)?.[1] ?? "").matchAll(/\(\s*"([A-Z_]+)"/g)].map((match) => match[1] ?? ""));

const SOURCES: readonly (readonly [string, Set<string>])[] = [
    ["ic", keysOf(source("_hosts/ic/src/sandbox/connect/launch.blood"), /fn fresh_env\([\s\S]*?\{\n([\s\S]*?)\n\}/)],
    ["ic for Intel Macs", keysOf(source("_hosts/ic/src/sandbox/connect.rs"), /let fresh: &\[\(&str, &str\)\] = &\[([\s\S]*?)\];/)],
];

// Capabilities that fail silently when missing; nothing here makes the sandbox refuse to start.
const REQUIRED = [
    // Reachability: the published address, the sandbox's signed proof, and the edge it presents that proof to.
    "SANDBOX_PUBLIC_URL",
    "SANDBOX_GRANT",
    "INGRESS_URL",
    // Identity and platform: the daemon's credential, the owner, the announce origin, the browser origin.
    "CONNECT_TOKEN",
    "OWNER_EMAIL",
    "PLATFORM_URL",
    "WEB_ORIGIN",
    "GOOGLE_CLIENT_ID",
    // The two pairings this machine can't re-derive: folder sync and device enrollment.
    "SYNC_PAIR_TOKEN",
    "HOST_PAIR_TOKEN",
    "HOST_PLATFORM",
    "HOST_LABEL",
] as const;

describe.each(SOURCES)("sandbox connect env of %s", (_name, keys) => {
    // A rewrite could make the extraction return nothing, passing every assertion below vacuously.
    it("extracts a plausible env set from the source", () => {
        expect(keys.size).toBeGreaterThanOrEqual(REQUIRED.length);
    });

    it("passes every key a connected sandbox cannot be without", () => {
        expect(REQUIRED.filter((key) => !keys.has(key))).toEqual([]);
    });

    // A project sandbox's folder is what the sandbox is: dropped by a recreate, the daemon would seed a starter beside it.
    // The retired projects host's flag (2026-10-21) is passed no more.
    it("passes a project sandbox's folder and no projects host's flag", () => {
        const placement = ["AGENT_AUTH_DIR", "SANDBOX_PROJECT_DIR", "SANDBOX_PROJECTS_HOST"];
        expect(placement.map((key) => [key, keys.has(key)])).toEqual([
            ["AGENT_AUTH_DIR", true],
            ["SANDBOX_PROJECT_DIR", true],
            ["SANDBOX_PROJECTS_HOST", false],
        ]);
    });

    it("passes only keys the run contract replays, so a recreate keeps them", () => {
        const replayed: readonly string[] = REPLAY_ENV;
        expect([...keys].filter((key) => !replayed.includes(key))).toEqual([]);
    });
});
