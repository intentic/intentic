import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createLogger } from "../../logger.js";
import { createAppState } from "../app-state.js";
import { appStateRoots } from "../app-state-roots.js";
import type { TreeEntry } from "../app-state-tree.js";
import { startAppHomes } from "./app-homes.js";
import { planBaked } from "./fill-homes.js";
import { HOME_FOLDERS, leftOutOfBundle } from "./home-folders.js";
import type { PlacePorts } from "./place-homes.js";

// A container's home and a history volume as folders on the real disk. The kernel's mounts need a privilege a suite does
// not have, so these run the way a container that may not mount does, by links, and hold the mount table to its text.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

let dir: string;
let history: string;
let containers: number;

const put = async (path: string, text: string, mtime = 1_700_000_000): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    await utimes(path, mtime, mtime);
};
const read = (path: string): Promise<string> => readFile(path, "utf8");

const refused: PlacePorts = {
    mount: async () => {
        throw new Error("mount: /root/.config: permission denied.");
    },
    unmount: async () => undefined,
    mountPoints: async () => new Set(),
};

// A fresh container: a home holding only what its image bakes.
const newContainer = async (baked: Readonly<Record<string, string>> = {}): Promise<string> => {
    const home = join(dir, `container-${(containers += 1)}`);
    await mkdir(home);
    for (const [path, text] of Object.entries(baked)) {
        await put(join(home, path), text);
    }
    return home;
};

const start = async (home: string, fresh: boolean, run = `run-of-${home}`, ports: PlacePorts = refused): Promise<void> => {
    const homes = await startAppHomes({ historyRoot: history, home, newContainer: fresh, logger, run, ports });
    await homes.ready;
};

const snapshotOf = (home: string) =>
    createAppState({
        store: join(history, "app-state"),
        specs: appStateRoots({ workspaceRoot: join(dir, "work"), home }),
        logger,
        openFiles: async () => [],
    });

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-homes-test-"));
    history = join(dir, "history");
    containers = 0;
    await mkdir(history);
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("apps' folders on the history volume", () => {
    test("a sign-in made in one container is there in the next, on the same volume", async () => {
        const first = await newContainer();
        await start(first, true);
        await put(join(first, ".config/discord/Local Storage/leveldb/000003.log"), "token");
        await put(join(first, ".local/share/TelegramDesktop/tdata/key_datas"), "key");
        await put(join(first, ".mozilla/firefox/profiles.ini"), "[Profile0]");
        await rm(first, { recursive: true });

        const second = await newContainer();
        await start(second, true);
        expect(await read(join(second, ".config/discord/Local Storage/leveldb/000003.log"))).toBe("token");
        expect(await read(join(second, ".local/share/TelegramDesktop/tdata/key_datas"))).toBe("key");
        expect(await read(join(second, ".mozilla/firefox/profiles.ini"))).toBe("[Profile0]");
    });

    test("tools' folders stay the container's, and what is written to one never reaches the volume", async () => {
        const first = await newContainer({ ".config/opencode/opencode.json": "v1", ".local/share/pnpm/pnpm": "9" });
        await start(first, true);
        await put(join(first, ".config/devin/session"), "s");
        expect(await read(join(first, ".config/opencode/opencode.json"))).toBe("v1");
        expect((await lstat(join(history, "app-homes/config/devin"))).isDirectory()).toBe(false);

        const second = await newContainer({ ".config/opencode/opencode.json": "v2", ".local/share/pnpm/pnpm": "10" });
        await start(second, true);
        expect(await read(join(second, ".config/opencode/opencode.json"))).toBe("v2");
        expect(await read(join(second, ".local/share/pnpm/pnpm"))).toBe("10");
        expect(existsSync(join(second, ".config/devin/session"))).toBe(false);
    });

    test("a sandbox from before gets its newest snapshot back, once, and never over what is there", async () => {
        const old = await newContainer();
        await put(join(old, ".config/discord/Preferences"), "signed in");
        await put(join(old, ".config/discord/Cache/data_0"), "cache");
        await put(join(old, ".config/opencode/opencode.db"), "agent");
        await put(join(old, ".local/share/app/state"), "one");
        await snapshotOf(old).take("manual");

        const first = await newContainer({ ".config/gtk-3.0/settings.ini": "image" });
        await start(first, true);
        expect(await read(join(first, ".config/discord/Preferences"))).toBe("signed in");
        expect(await read(join(first, ".local/share/app/state"))).toBe("one");
        expect(await read(join(first, ".config/gtk-3.0/settings.ini"))).toBe("image");
        expect(existsSync(join(first, ".config/discord/Cache"))).toBe(false);
        expect(existsSync(join(history, "app-homes/.incoming"))).toBe(false);

        // Signed out and the data removed by the owner: the snapshot stays a snapshot.
        await rm(join(first, ".config/discord"), { recursive: true });
        await put(join(first, ".local/share/app/state"), "two");
        const second = await newContainer();
        await start(second, true);
        expect(existsSync(join(second, ".config/discord"))).toBe(false);
        expect(await read(join(second, ".local/share/app/state"))).toBe("two");
    });

    test("a fill cut short takes up where it stopped, and leaves what an app wrote meanwhile", async () => {
        const old = await newContainer();
        await put(join(old, ".config/slack/state"), "old");
        await put(join(old, ".config/discord/state"), "old");
        await snapshotOf(old).take("manual");
        // What a start killed mid-copy left: half of a folder still on its way in, and one that got there and was used.
        await put(join(history, "app-homes/.incoming/config/discord/half"), "");
        await put(join(history, "app-homes/config/slack/state"), "newer");

        const home = await newContainer();
        await start(home, true);
        expect(await read(join(home, ".config/slack/state"))).toBe("newer");
        expect(await read(join(home, ".config/discord/state"))).toBe("old");
        expect(existsSync(join(home, ".config/discord/half"))).toBe(false);
    });

    test("a container of an older build keeps its folders as they are", async () => {
        const home = await newContainer();
        await put(join(home, ".config/discord/Preferences"), "open now");
        await start(home, false);
        expect((await lstat(join(home, ".config"))).isDirectory()).toBe(true);
        expect(await read(join(home, ".config/discord/Preferences"))).toBe("open now");
        expect(existsSync(join(history, "app-homes"))).toBe(false);
    });

    test("locks of the last container's apps go with it, and one held now stays through a daemon restart", async () => {
        const first = await newContainer();
        await start(first, true);
        for (const lock of [
            ".config/discord/SingletonLock",
            ".config/BraveSoftware/Brave-Browser/SingletonLock",
            ".mozilla/firefox/p.default/lock",
        ]) {
            await mkdir(dirname(join(first, lock)), { recursive: true });
            await symlink("oldhost-41", join(first, lock));
        }
        await put(join(first, ".config/libreoffice/4/.lock"), "oldhost");
        await put(join(first, ".config/app/lock"), "an app's own file by that name");
        await start(first, false);
        expect(await readlink(join(first, ".config/discord/SingletonLock"))).toBe("oldhost-41");

        const second = await newContainer();
        await start(second, true);
        const locks = [
            ".config/discord/SingletonLock",
            ".config/BraveSoftware/Brave-Browser/SingletonLock",
            ".mozilla/firefox/p.default/lock",
            ".config/libreoffice/4/.lock",
            ".config/app/lock",
        ];
        const left = await Promise.all(
            locks.map((path) =>
                lstat(join(second, path)).then(
                    () => [path],
                    () => [],
                ),
            ),
        );
        expect(left.flat()).toEqual([".config/app/lock"]);
    });

    test("a container restarted, or started again by its daemon, finds everything where it was", async () => {
        const home = await newContainer({ ".local/share/flatpak/repo": "image" });
        await start(home, true, "boot-1");
        await put(join(home, ".config/app/settings"), "mine");
        await start(home, false, "boot-1");
        await start(home, false, "boot-2");
        expect(await read(join(home, ".config/app/settings"))).toBe("mine");
        expect(await read(join(home, ".local/share/flatpak/repo"))).toBe("image");
    });

    test("where mounting is allowed, each folder is bound over the home's and its tools' folders bound back", async () => {
        const mounted: string[] = [];
        const home = await newContainer({ ".config/opencode/opencode.json": "image" });
        const ports: PlacePorts = {
            ...refused,
            mount: async (fstab) => {
                mounted.push(...fstab.trim().split("\n"));
            },
        };
        const folders = HOME_FOLDERS.filter(({ id }) => id === "config").map((folder) => ({ ...folder, programs: ["opencode"] }));
        await (
            await startAppHomes({ historyRoot: history, home, newContainer: true, logger, run: "r", ports, folders })
        ).ready;
        const aside = join(home, ".intentic-homes/mounted/config");
        expect(mounted).toEqual([
            `${join(home, ".config")} ${aside} none bind 0 0`,
            `${join(history, "app-homes/config")} ${join(home, ".config")} none bind 0 0`,
            `${join(aside, "opencode")} ${join(home, ".config/opencode")} none bind 0 0`,
        ]);
    });
});

const file = (path: string, mtimeMs: number, extra: Partial<TreeEntry> = {}): TreeEntry => ({
    root: "config",
    path,
    kind: "file",
    size: 4,
    mtimeMs,
    mode: 0o644,
    uid: 0,
    gid: 0,
    ...extra,
});
const byPath = (...entries: readonly TreeEntry[]): Map<string, TreeEntry> => new Map(entries.map((entry) => [entry.path, entry]));

test("a new image's own files replace the last one's, except where somebody changed or deleted them", () => {
    const before = [file("a", 1), file("b", 1), file("c", 1), file("gone", 1), file("gone-but-edited", 1)];
    const now = [file("a", 2), file("b", 2), file("c", 2), file("new", 2), file("theirs", 2)];
    const live = byPath(file("a", 1), file("b", 9), file("gone", 1), file("gone-but-edited", 9), file("theirs", 5));
    const plan = planBaked(now, before, live);
    expect(plan.put.map(({ path }) => path)).toEqual(["a", "new"]);
    expect(plan.remove.map(({ path }) => path)).toEqual(["gone"]);
});

test("a bundle takes an app's own files, not its caches, the tools' folders or a snapshot on its way in", () => {
    const taken = (path: string, isDir = false): boolean => !leftOutOfBundle(path, isDir);
    expect(taken("app-homes", true)).toBe(true);
    expect(taken("app-homes/config/discord/modules/node_modules", true)).toBe(true);
    expect(taken("app-homes/config/discord/Cookies")).toBe(true);
    expect(taken("app-homes/config/discord/Cache", true)).toBe(false);
    expect(taken("app-homes/config/discord/SingletonLock")).toBe(false);
    expect(taken("app-homes/config/opencode", true)).toBe(false);
    expect(taken("app-homes/flatpak/org.app/cache", true)).toBe(false);
    expect(taken("app-homes/.incoming", true)).toBe(false);
    expect(taken("gits/intentic/config")).toBe(true);
});
