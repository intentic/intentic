import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdOwnDomain } from "./own-domain.js";

// The owner's domain as an accepted announce names it: told to what answers at it, and there after a restart with no
// platform to ask.

const ID = "abcdef012345";
const volume = () => mkdtemp(join(tmpdir(), "own-domain-"));

test("a domain is told once per change and kept across a restart, and so is its removal", async () => {
    const root = await volume();
    const own = holdOwnDomain(root, ID);
    expect(own.current()).toBeUndefined();
    const heard: Array<string | undefined> = [];
    const stop = own.onChange(() => heard.push(own.current()?.domain));
    await own.learn(null);
    await own.learn("dev.acme.test");
    expect(own.current()).toEqual({ domain: "dev.acme.test", sandboxId: ID });
    expect(holdOwnDomain(root, ID).current()).toEqual({ domain: "dev.acme.test", sandboxId: ID });
    // Every hourly announce names it again: nothing is written when nothing changed.
    const written = (await stat(join(root, "own-domain.json"))).mtimeMs;
    await own.learn("dev.acme.test");
    expect((await stat(join(root, "own-domain.json"))).mtimeMs).toBe(written);
    await own.learn(null);
    expect(heard).toEqual(["dev.acme.test", undefined]);
    expect(holdOwnDomain(root, ID).current()).toBeUndefined();
    stop();
    await own.learn("dev.other.test");
    expect(heard).toHaveLength(2);
    expect(JSON.parse(await readFile(join(root, "own-domain.json"), "utf8"))).toMatchObject({ domain: "dev.other.test" });
});

test("a damaged file names none, and a sandbox with no minted id has no names to stand beside", async () => {
    const root = await volume();
    await writeFile(join(root, "own-domain.json"), `{"domain":`);
    expect(holdOwnDomain(root, ID).current()).toBeUndefined();
    const unnamed = holdOwnDomain(await volume(), undefined);
    await unnamed.learn("dev.acme.test");
    expect(unnamed.current()).toBeUndefined();
});
