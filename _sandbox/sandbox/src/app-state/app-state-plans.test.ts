import { WORKSPACE_ROOT } from "@intentic/constants";
import { appStateRoots, takenBy } from "./app-state-roots.js";
import type { TreeEntry } from "./app-state-tree.js";
import { holdersOf } from "./open-files.js";
import { planRestore } from "./restore-plan.js";
import { planSnapshot, type StoredEntry } from "./snapshot-plan.js";

const file = (path: string, size = 10, mtimeMs = 1000, root = "browser"): TreeEntry => ({ root, path, kind: "file", size, mtimeMs, mode: 0o600, uid: 0, gid: 0 });
const dir = (path: string, root = "browser"): TreeEntry => ({ root, path, kind: "dir", size: 0, mtimeMs: 0, mode: 0o700, uid: 0, gid: 0 });
const link = (path: string, target: string): TreeEntry => ({ root: "browser", path, kind: "symlink", size: 0, mtimeMs: 0, mode: 0o777, uid: 0, gid: 0, target });
const stored = (entry: TreeEntry, ino: number): StoredEntry => ({ ...entry, ino });

describe("planning a snapshot", () => {
    const live = [dir("p"), dir("p/Default"), file("p/Local State"), file("p/Default/History", 100), link("p/current", "Default")];

    test("the first one copies every file", () => {
        const plan = planSnapshot(live, undefined);
        expect(plan.changed).toBe(true);
        expect(plan.steps.map((step) => `${step.action} ${step.entry.path}`)).toEqual([
            "mkdir p",
            "mkdir p/Default",
            "copy p/Local State",
            "copy p/Default/History",
            "symlink p/current",
        ]);
        expect(plan).toMatchObject({ copied: 2, linked: 0, copyBytes: 110 });
    });

    test("one equal to the previous is not needed", () => {
        const previous = live.map((entry, index) => stored(entry, entry.kind === "file" ? index + 1 : 0));
        expect(planSnapshot(live, previous).changed).toBe(false);
    });

    test("unchanged files link to the previous copy and changed ones are copied", () => {
        const previous = live.map((entry, index) => stored(entry, entry.kind === "file" ? index + 1 : 0));
        const now = [dir("p"), dir("p/Default"), file("p/Local State"), file("p/Default/History", 120, 2000), link("p/current", "Default")];
        const plan = planSnapshot(now, previous);
        expect(plan.changed).toBe(true);
        expect(plan.steps.filter((step) => step.entry.kind === "file").map((step) => [step.entry.path, step.action, step.from?.ino])).toEqual([
            ["p/Local State", "link", 3],
            ["p/Default/History", "copy", undefined],
        ]);
        expect(plan).toMatchObject({ copied: 1, linked: 1, copyBytes: 120 });
    });

    test("a file deleted since the previous one is a change", () => {
        const previous = live.map((entry, index) => stored(entry, index + 1));
        expect(planSnapshot(live.slice(0, -1), previous).changed).toBe(true);
    });

    test("a mode change is a change, and the file is copied again", () => {
        const previous = live.map((entry, index) => stored(entry, index + 1));
        const now = live.map((entry) => (entry.path === "p/Local State" ? { ...entry, mode: 0o644 } : entry));
        const plan = planSnapshot(now, previous);
        expect(plan.changed).toBe(true);
        expect(plan.steps.find((step) => step.entry.path === "p/Local State")?.action).toBe("copy");
    });
});

describe("planning a restore", () => {
    const snapshot = [dir("p"), dir("p/Default"), file("p/Local State"), file("p/Default/History", 100), file("p/Default/Cookies", 50), link("p/current", "Default")];

    test("a tree that is as the snapshot holds it changes nothing", () => {
        expect(planRestore(snapshot, snapshot)).toEqual({ remove: [], gone: 0, create: [], settle: [], unchanged: snapshot.length });
    });

    test("puts back what is missing or changed and removes what is new, a new folder whole", () => {
        const live = [
            dir("p"),
            dir("p/Default"),
            file("p/Local State"),
            // Changed since.
            file("p/Default/History", 100, 5000),
            // p/Default/Cookies deleted, p/current deleted.
            // Made since: a folder with two files, and a file.
            dir("p/Default/Extension"),
            file("p/Default/Extension/a.js"),
            file("p/Default/Extension/b.js"),
            file("p/Default/Junk"),
        ];
        const plan = planRestore(snapshot, live);
        expect(plan.remove.map((entry) => entry.path).toSorted()).toEqual(["p/Default/Extension", "p/Default/Junk"]);
        expect(plan.gone).toBe(4);
        expect(plan.create.map((entry) => entry.path)).toEqual(["p/Default/History", "p/Default/Cookies", "p/current"]);
        expect(plan.unchanged).toBe(3);
    });

    test("something of another kind where an entry was is removed and the entry put back", () => {
        const live = [dir("p"), dir("p/Default"), dir("p/Local State"), file("p/Local State/x"), file("p/Default/History", 100), file("p/Default/Cookies", 50), file("p/current")];
        const plan = planRestore(snapshot, live);
        // The folder standing where a file was goes whole; its contents are not listed apart.
        expect(plan.remove.map((entry) => entry.path).toSorted()).toEqual(["p/Local State", "p/current"]);
        expect(plan.create.map((entry) => entry.path)).toEqual(["p/Local State", "p/current"]);
    });

    test("removes deepest first and settles a folder whose mode moved", () => {
        const live = [{ ...dir("p"), mode: 0o755 }, dir("p/Default"), dir("p/x"), dir("p/x/y"), file("p/x/y/z"), ...snapshot.slice(2)];
        const plan = planRestore(snapshot, live);
        expect(plan.remove.map((entry) => entry.path)).toEqual(["p/x"]);
        expect(plan.settle).toEqual([dir("p")]);
    });

    test("a root the snapshot holds nothing of is emptied", () => {
        const plan = planRestore([], [dir("a"), file("a/b"), file("c")]);
        expect(plan.remove.map((entry) => entry.path).toSorted()).toEqual(["a", "c"]);
        expect(plan.gone).toBe(3);
    });
});

describe("what holds a restore up", () => {
    const specs = appStateRoots({ workspaceRoot: WORKSPACE_ROOT, home: "/root" });

    test("a file under a root, outside a cache and a tool's own folder", () => {
        expect(takenBy(specs, `${WORKSPACE_ROOT}/.intentic/local/browser/_own/Default/History`)).toBe(true);
        expect(takenBy(specs, `${WORKSPACE_ROOT}/.intentic/local/browser/_on-screen-chromium/Default/Cookies`)).toBe(true);
        expect(takenBy(specs, "/root/.var/app/org.gnome.Calculator/config/settings.ini")).toBe(true);
        expect(takenBy(specs, "/root/.config/libreoffice/4/user/registrymodifications.xcu")).toBe(true);
        // Caches, the agent tools' state, Flatpak's installation and the daemon's stores beside the profiles.
        expect(takenBy(specs, `${WORKSPACE_ROOT}/.intentic/local/browser/_own/Default/Cache/Cache_Data/data_1`)).toBe(false);
        expect(takenBy(specs, "/root/.local/share/opencode/opencode.db")).toBe(false);
        expect(takenBy(specs, "/root/.local/share/flatpak/repo/config")).toBe(false);
        expect(takenBy(specs, "/root/.var/app/org.gnome.Calculator/cache/x")).toBe(false);
        expect(takenBy(specs, `${WORKSPACE_ROOT}/.intentic/local/browser/identity.passkeys.json`)).toBe(false);
        expect(takenBy(specs, `${WORKSPACE_ROOT}/.intentic/local/browser2/x`)).toBe(false);
        expect(takenBy(specs, `${WORKSPACE_ROOT}/src/index.ts`)).toBe(false);
    });

    test("names each process once, by the first such file it holds", () => {
        const holders = holdersOf(
            [
                { pid: 10, command: "chrome", paths: ["/dev/null", `${WORKSPACE_ROOT}/.intentic/local/browser/_own/Default/History`, `${WORKSPACE_ROOT}/.intentic/local/browser/_own/Default/Cookies`] },
                { pid: 11, command: "opencode", paths: ["/root/.local/share/opencode/opencode.db"] },
                { pid: 12, command: "bash", paths: ["/root/.config/gtk-3.0"] },
            ],
            (path) => takenBy(specs, path),
        );
        expect(holders).toEqual([
            { pid: 10, command: "chrome", path: `${WORKSPACE_ROOT}/.intentic/local/browser/_own/Default/History` },
            { pid: 12, command: "bash", path: "/root/.config/gtk-3.0" },
        ]);
    });
});
