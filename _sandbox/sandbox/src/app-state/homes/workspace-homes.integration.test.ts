import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createLogger } from "../../logger.js";
import { startAppHomes } from "./app-homes.js";
import type { PlacePorts } from "./place-homes.js";

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

let dir: string;
let history: string;
let kept: string;

const OLDER = 1_700_000_000;
const NEWER = 1_800_000_000;
const put = async (path: string, text: string, mtime = OLDER): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    await utimes(path, mtime, mtime);
};
const read = (path: string): Promise<string> => readFile(path, "utf8");

const refused: PlacePorts = {
    mount: async () => {
        throw new Error("mount: permission denied.");
    },
    unmount: async () => undefined,
    mountPoints: async () => new Set(),
};

let containers = 0;
const start = async (home = join(dir, `container-${(containers += 1)}`), run = home): Promise<string> => {
    const newContainer = !existsSync(home);
    await mkdir(home, { recursive: true });
    await (
        await startAppHomes({ historyRoot: history, home, keptInWorkspace: kept, newContainer, logger, run, ports: refused })
    ).ready;
    return home;
};

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-kept-homes-"));
    history = join(dir, "history");
    kept = join(dir, "work/.intentic/local/apps");
    await mkdir(history);
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("a folder kept in the workspace moves in where the home has nothing, or only the link to it", async () => {
    await put(join(kept, ".config/discord/Local Storage/leveldb/000003.log"), "token");
    await put(join(kept, ".config/discord/Cache/data_0"), "cache");
    await symlink("another-host-123", join(kept, ".config/discord/SingletonLock"));
    await put(join(kept, ".local/share/onlyoffice/state"), "office");
    await put(join(kept, ".zoom/data/zoomus.db"), "zoom");
    await mkdir(join(history, "app-homes/config"), { recursive: true });
    await symlink(join(kept, ".config/discord"), join(history, "app-homes/config/discord"));
    // One whose folder is gone, behind which its app could not even make a new one.
    await symlink(join(kept, ".config/Slack"), join(history, "app-homes/config/Slack"));

    const home = await start();
    expect((await lstat(join(history, "app-homes/config/discord"))).isDirectory()).toBe(true);
    expect(await read(join(home, ".config/discord/Local Storage/leveldb/000003.log"))).toBe("token");
    expect((await readdir(join(home, ".config/discord"))).toSorted()).toEqual(["Local Storage"]);
    expect(await read(join(home, ".local/share/onlyoffice/state"))).toBe("office");
    expect(await read(join(home, ".zoom/data/zoomus.db"))).toBe("zoom");
    expect(await readdir(join(history, "app-homes/config"))).not.toContain("Slack");
    expect(existsSync(kept)).toBe(false);
    expect(await readdir(join(history, "app-homes"))).not.toContain(".aside");
});

test("where both hold something the one written to last stays, and the other is kept aside", async () => {
    await put(join(kept, ".config/discord/state"), "signed in", NEWER);
    await put(join(history, "app-homes/config/discord/state"), "signed out");
    await put(join(kept, ".config/Slack/state"), "old");
    await put(join(history, "app-homes/config/Slack/state"), "current", NEWER);
    await put(join(kept, ".thunderbird/profiles.ini"), "new", NEWER);
    await put(join(history, "app-homes/thunderbird/profiles.ini"), "old");
    // A cache says nothing about who was used last.
    await put(join(history, "app-homes/config/discord/Cache/data_0"), "cache", NEWER + 1);

    const home = await start();
    expect(await read(join(home, ".config/discord/state"))).toBe("signed in");
    expect(await read(join(home, ".config/Slack/state"))).toBe("current");
    expect(await read(join(home, ".thunderbird/profiles.ini"))).toBe("new");
    const aside = join(history, "app-homes/.aside");
    expect(await read(join(aside, "config/discord/state"))).toBe("signed out");
    expect(await read(join(aside, "config/Slack/state"))).toBe("old");
    expect(await read(join(aside, "thunderbird/profiles.ini"))).toBe("old");
    expect(existsSync(kept)).toBe(false);
});

test("nothing moves while the container's apps may be running", async () => {
    const home = await start();
    await put(join(kept, ".config/discord/state"), "open");
    await start(home);
    expect(await read(join(kept, ".config/discord/state"))).toBe("open");
    await start(home, "restarted");
    expect(await read(join(home, ".config/discord/state"))).toBe("open");
});
