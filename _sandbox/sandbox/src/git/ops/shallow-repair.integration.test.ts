import { join } from "node:path";
import { commit, published, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { repairShallow } from "./shallow-repair.js";

const repair = (dir: string) => repairShallow(dir, "repo", silentLogger);
const visible = (dir: string): Promise<string> => sh(dir, "rev-list", "--count", "HEAD");
const isShallow = (dir: string): Promise<string> => sh(dir, "rev-parse", "--is-shallow-repository");

// A full clone of five commits whose history a narrowed fetch then cut to two.
const cut = async () => {
    const { origin, clone } = await published();
    for (let made = 0; made < 4; made += 1) {
        await commit(clone);
    }
    await sh(clone, "push", "-q", "origin", "main");
    await sh(clone, "fetch", "-q", "--depth", "2", `file://${origin}`, "main");
    expect([await isShallow(clone), await visible(clone)]).toEqual(["true", "2"]);
    return { origin, clone };
};

test("undoes a cut that `git fetch --depth` made in a full clone, except while git holds its lock to write it", async () => {
    const { clone } = await cut();
    await write(clone, { ".git/shallow.lock": "" });
    expect(await repair(clone)).toBe("kept");
    expect(await isShallow(clone)).toBe("true");
    await write(clone, { ".git/shallow.lock": undefined });
    expect(await repair(clone)).toBe("repaired");
    expect([await isShallow(clone), await visible(clone)]).toEqual(["false", "5"]);
    expect(await Bun.file(join(clone, ".git", "shallow.lock")).exists()).toBe(false);
    expect(await repair(clone)).toBe("whole");
});

test("leaves a clone made shallow on purpose alone, asked again too, and a folder that is no repository", async () => {
    const { origin } = await cut();
    const dir = await tempDir();
    await sh(dir, "clone", "-q", "--depth", "2", `file://${origin}`, "thin");
    expect([await repair(join(dir, "thin")), await repair(join(dir, "thin"))]).toEqual(["kept", "kept"]);
    expect(await visible(join(dir, "thin"))).toBe("2");
    expect(await repair(dir)).toBe("whole");
});
