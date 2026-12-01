import { adviseInstall, groupInstalls, STALE_MS } from "./install-advice.js";

const NOW = 100 * STALE_MS;
const fresh = { sessions: 2, live: true, lastAt: NOW - 1_000, answered: false, owner: undefined };

test("a script that installs the tool itself is the strongest reason, stronger than weeks of nobody needing it", () => {
    const owner = { tool: "cargo-zigbuild", path: "scripts/build-ic.sh", image: false };
    expect(adviseInstall({ ...fresh, owner }, NOW)).toEqual({ verdict: "dismiss", reason: "repo-script", path: "scripts/build-ic.sh" });
    expect(adviseInstall({ ...fresh, owner, live: false, lastAt: 0 }, NOW)?.reason).toBe("repo-script");
});

test("weeks without an install, with the container lacking it, read as unused before a project's Dockerfile does", () => {
    const owner = { tool: "meson", path: "castd/build.Dockerfile", image: true };
    expect(adviseInstall({ ...fresh, live: false, lastAt: NOW - STALE_MS - 1 }, NOW)).toEqual({ verdict: "dismiss", reason: "unused" });
    expect(adviseInstall({ ...fresh, owner, live: false, lastAt: NOW - STALE_MS - 1 }, NOW)?.reason).toBe("unused");
    expect(adviseInstall({ ...fresh, owner }, NOW)).toEqual({ verdict: "dismiss", reason: "project-image", path: "castd/build.Dockerfile" });
});

test("a live tool sessions keep installing is worth keeping; one session, or one a rebuild cleared, is not a decision yet", () => {
    expect(adviseInstall(fresh, NOW)).toEqual({ verdict: "add", reason: "recurring" });
    expect(adviseInstall({ ...fresh, sessions: 1 }, NOW)).toEqual({ verdict: "wait", reason: "one-session" });
    expect(adviseInstall({ ...fresh, live: false }, NOW)).toEqual({ verdict: "wait", reason: "gone" });
    // A live tool is never stale, however long ago it went in: the container still has it.
    expect(adviseInstall({ ...fresh, lastAt: 0 }, NOW)?.reason).toBe("recurring");
});

test("an answered row is advised nothing", () => {
    expect(adviseInstall({ ...fresh, answered: true }, NOW)).toBeUndefined();
});

test("rows sharing any command are one batch, transitively, named by their first row; a row alone has none", () => {
    const groups = groupInstalls([
        { tool: "jq", commands: ["apt-get install -y jq"] },
        { tool: "meson", commands: ["apt-get install -y meson ninja-build"] },
        { tool: "ninja-build", commands: ["apt-get install -y meson ninja-build", "apt-get install -y ninja-build nasm"] },
        { tool: "nasm", commands: ["apt-get install -y ninja-build nasm"] },
    ]);
    expect(Object.fromEntries(groups)).toEqual({ meson: "meson", "ninja-build": "meson", nasm: "meson" });
});

test("a batch joined late keeps its first row's name", () => {
    const groups = groupInstalls([
        { tool: "a", commands: ["one"] },
        { tool: "b", commands: ["two"] },
        { tool: "c", commands: ["two", "one"] },
    ]);
    expect(Object.fromEntries(groups)).toEqual({ a: "a", b: "a", c: "a" });
});
