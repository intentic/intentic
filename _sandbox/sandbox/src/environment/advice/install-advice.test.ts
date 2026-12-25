import type { InstallAdvice, InstallOwner } from "@intentic/sandbox-contract/schemas/environment";
import { adviseInstall, groupInstalls, STALE_MS } from "./install-advice.js";

const NOW = 100 * STALE_MS;
const fresh = { sessions: 2, live: true, lastAt: NOW - 1_000, answered: false, owner: undefined };
const gone = { live: false, lastAt: NOW - STALE_MS - 1 };
const script: InstallOwner = { tool: "t", path: "scripts/build-ic.sh", image: false };
const dockerfile: InstallOwner = { tool: "t", path: "castd/build.Dockerfile", image: true };

test.each<[string, Partial<Parameters<typeof adviseInstall>[0]>, InstallAdvice | undefined]>([
    ["a script installs it itself, however long nobody needed it", { ...gone, owner: script }, { verdict: "dismiss", reason: "repo-script", path: script.path }],
    ["nobody installed it for weeks, a project's Dockerfile or not", { ...gone, owner: dockerfile }, { verdict: "dismiss", reason: "unused" }],
    ["a project's Dockerfile installs it", { owner: dockerfile }, { verdict: "dismiss", reason: "project-image", path: dockerfile.path }],
    ["sessions keep installing it, and the container has it, however long ago", { lastAt: 0 }, { verdict: "add", reason: "recurring" }],
    ["one session installed it", { sessions: 1 }, { verdict: "wait", reason: "one-session" }],
    ["a rebuild cleared it", { live: false }, { verdict: "wait", reason: "gone" }],
    ["the owner has answered", { answered: true, owner: script }, undefined],
])("advice when %s", (_when, facts, advice) => {
    expect(adviseInstall({ ...fresh, ...facts }, NOW)).toEqual(advice);
});

test("rows sharing any command are one batch, transitively, named by their first row; a row alone has none", () => {
    const groups = groupInstalls([
        { tool: "jq", commands: ["apt-get install -y jq"] },
        { tool: "meson", commands: ["one"] },
        { tool: "ninja-build", commands: ["two"] },
        { tool: "nasm", commands: ["two", "one"] },
    ]);
    expect(Object.fromEntries(groups)).toEqual({ meson: "meson", "ninja-build": "meson", nasm: "meson" });
});
