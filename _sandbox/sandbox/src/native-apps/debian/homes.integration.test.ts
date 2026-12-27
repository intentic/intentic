import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepFolders } from "./homes.js";

let root: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "app-homes-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const homes = (home: string) => ({ home: join(root, home), kept: join(root, "kept") });
const DISCORD = ".config/discord";

test("what an app keeps outlives the home folder it was made in, and its open mark does not", async () => {
    const before = homes("before");
    await mkdir(join(before.home, DISCORD), { recursive: true });
    await writeFile(join(before.home, DISCORD, "Cookies"), "signed in");
    await symlink("old-container-229", join(before.home, DISCORD, "SingletonLock"));
    await keepFolders(before, [DISCORD]);
    expect(await readlink(join(before.home, DISCORD))).toBe(join(root, "kept", DISCORD));

    // The rebuilt container: an empty home folder.
    const after = homes("after");
    await keepFolders(after, [DISCORD]);
    await keepFolders(after, [DISCORD]);
    expect(await readFile(join(after.home, DISCORD, "Cookies"), "utf8")).toBe("signed in");
    await expect(lstat(join(after.home, DISCORD, "SingletonLock"))).rejects.toThrow("ENOENT");
});

test("a folder used here while another is kept is left as it is", async () => {
    const here = homes("here");
    for (const [folder, words] of [[join(root, "kept", DISCORD), "kept"], [join(here.home, DISCORD), "used here"]] as const) {
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, "Cookies"), words);
    }
    await keepFolders(here, [DISCORD]);
    expect(await readFile(join(here.home, DISCORD, "Cookies"), "utf8")).toBe("used here");
    expect(await readFile(join(root, "kept", DISCORD, "Cookies"), "utf8")).toBe("kept");
});
