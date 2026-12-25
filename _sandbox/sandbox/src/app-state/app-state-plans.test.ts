import { WORKSPACE_ROOT } from "@intentic/constants";
import { appStateRoots, takenBy } from "./app-state-roots.js";
import type { TreeEntry } from "./app-state-tree.js";
import { planRestore } from "./restore-plan.js";
import { planSnapshot, type StoredEntry } from "./snapshot-plan.js";

const base = { root: "browser", size: 0, mtimeMs: 0, uid: 0, gid: 0 };
const file = (path: string, size = 10, mtimeMs = 1000): TreeEntry => ({ ...base, path, kind: "file", size, mtimeMs, mode: 0o600 });
const dir = (path: string): TreeEntry => ({ ...base, path, kind: "dir", mode: 0o700 });
const link = (path: string, target: string): TreeEntry => ({ ...base, path, kind: "symlink", mode: 0o777, target });
const paths = (entries: readonly TreeEntry[]): string[] => entries.map((entry) => entry.path).toSorted();

test("a snapshot names the previous one's copy of an unchanged file, copies a changed one, and is not needed where nothing moved", () => {
    const live = [dir("p"), dir("p/Default"), file("p/Local State"), file("p/Default/History", 100), link("p/current", "Default")];
    const previous = live.map((entry, index): StoredEntry => ({ ...entry, ino: entry.kind === "file" ? index + 1 : 0 }));
    expect(planSnapshot(live, previous).changed).toBe(false);
    expect(planSnapshot(live, undefined)).toMatchObject({ changed: true, copied: 2, reused: 0 });
    // A deletion alone is a change, though no file has to be read for it.
    expect(planSnapshot(live.slice(0, -1), previous)).toMatchObject({ changed: true, copied: 0, reused: 2 });
    // Content moved (size and time), or the mode alone.
    for (const changed of [file("p/Default/History", 120, 2000), { ...file("p/Default/History", 100), mode: 0o644 }]) {
        const plan = planSnapshot(live.with(3, changed), previous);
        expect(plan).toMatchObject({ changed: true, copied: 1, reused: 1 });
        expect(plan.steps.filter((step) => step.entry.kind === "file").map((step) => [step.entry.path, step.action, step.from?.ino])).toEqual([
            ["p/Local State", "reuse", 3],
            ["p/Default/History", "copy", undefined],
        ]);
    }
});

describe("planning a restore", () => {
    const snapshot = [dir("p"), dir("p/Default"), file("p/Local State"), file("p/Default/History", 100), file("p/Default/Cookies", 50), link("p/current", "Default")];

    test("puts back what is missing or changed, removes what is new, and settles a folder whose mode moved", () => {
        expect(planRestore(snapshot, snapshot)).toEqual({ remove: [], gone: 0, create: [], settle: [], unchanged: snapshot.length });
        const live = [
            { ...dir("p"), mode: 0o755 },
            dir("p/Default"),
            file("p/Local State"),
            file("p/Default/History", 100, 5000),
            // Made since: a folder that goes whole, whatever is in it, and a file whose name only starts like the folder's.
            dir("p/Default/Extension"),
            dir("p/Default/Extension/js"),
            file("p/Default/Extension/js/a.js"),
            file("p/Default/Extension.log"),
        ];
        const plan = planRestore(snapshot, live);
        expect(paths(plan.remove)).toEqual(["p/Default/Extension", "p/Default/Extension.log"]);
        expect(plan.gone).toBe(4);
        expect(paths(plan.create)).toEqual(["p/Default/Cookies", "p/Default/History", "p/current"]);
        expect(plan.settle).toEqual([dir("p")]);
        expect(plan.unchanged).toBe(2);
    });

    test("something of another kind where an entry was is removed whole and the entry put back", () => {
        const live = [dir("p"), dir("p/Default"), dir("p/Local State"), file("p/Local State/x"), file("p/Default/History", 100), file("p/Default/Cookies", 50), link("p/current", "elsewhere")];
        const plan = planRestore(snapshot, live);
        expect(paths(plan.remove)).toEqual(["p/Local State", "p/current"]);
        expect(paths(plan.create)).toEqual(["p/Local State", "p/current"]);
    });
});

test("a restore waits for a file open under a root, and not for a cache, a tool's own folder or the daemon's stores", () => {
    const specs = appStateRoots({ workspaceRoot: WORKSPACE_ROOT, home: "/root" });
    const browser = `${WORKSPACE_ROOT}/.intentic/local/browser`;
    const held = [`${browser}/_own/Default/History`, "/root/.var/app/org.gnome.Calculator/config/settings.ini", "/root/.config/libreoffice/4/user/x.xcu"];
    const free = [
        `${browser}/_own/Default/Cache/Cache_Data/data_1`,
        `${browser}/identity.passkeys.json`,
        `${browser}2/x`,
        "/root/.local/share/opencode/opencode.db",
        "/root/.local/share/flatpak/repo/config",
        "/root/.var/app/org.gnome.Calculator/cache/x",
        `${WORKSPACE_ROOT}/src/index.ts`,
    ];
    expect([...held, ...free].filter((path) => takenBy(specs, path))).toEqual(held);
});
