import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileStanding, secretSeal, STANDING_FILE } from "./standing.js";

// An unlock kept across restarts, as the service keeps it: the vault key sealed in a file of the vault's folder, opened
// only with the service's own secret, and only until the time sealed with it.

let dir: string;
const secret = randomBytes(32);

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "standing-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const standingIn = (folder: string, key: Buffer = secret) => fileStanding(join(folder, STANDING_FILE), folder, secretSeal(() => Promise.resolve(key)));

test("keeps the vault key until its time, and the file never holds it in the clear", async () => {
    const vaultKey = randomBytes(32);
    const standing = standingIn(dir);
    expect(await standing.save(vaultKey, 2_000)).toBe(true);
    const text = await readFile(join(dir, STANDING_FILE), "utf8");
    expect(text).not.toContain(vaultKey.toString("base64"));
    expect(text).not.toContain(vaultKey.toString("hex"));
    if (process.platform !== "win32") {
        expect((await stat(join(dir, STANDING_FILE))).mode & 0o077).toBe(0);
    }
    const loaded = await standing.load(1_000);
    expect(loaded?.until).toBe(2_000);
    expect(loaded?.key.equals(vaultKey)).toBe(true);
});

test("opens nothing once its time is up, and removes the file", async () => {
    const standing = standingIn(dir);
    await standing.save(randomBytes(32), 2_000);
    expect(await standing.load(2_000)).toBeUndefined();
    await expect(stat(join(dir, STANDING_FILE))).rejects.toThrow();
});

test("a file whose end was rewritten later opens nothing", async () => {
    const standing = standingIn(dir);
    await standing.save(randomBytes(32), 2_000);
    const path = join(dir, STANDING_FILE);
    // The end rewritten in the file's text, as a process able to write the folder would.
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace('"until":2000', '"until":9000'));
    expect(await readFile(path, "utf8")).toContain('"until":9000');
    expect(await standing.load(1_000)).toBeUndefined();
});

test("another service's secret opens nothing", async () => {
    await standingIn(dir).save(randomBytes(32), 2_000);
    expect(await standingIn(dir, randomBytes(32)).load(1_000)).toBeUndefined();
});

test("clear removes it, and a missing file is no unlock", async () => {
    const standing = standingIn(dir);
    expect(await standing.load(1_000)).toBeUndefined();
    await standing.save(randomBytes(32), 2_000);
    await standing.clear();
    expect(await standing.load(1_000)).toBeUndefined();
});

test("a seal that fails keeps nothing, so a restart locks", async () => {
    const standing = fileStanding(join(dir, STANDING_FILE), dir, { seal: () => Promise.resolve({ ok: false, reason: "DPAPI: no profile" }), open: () => Promise.resolve({ ok: false, reason: "never" }) });
    expect(await standing.save(randomBytes(32), 2_000)).toBe(false);
    expect(await standing.load(1_000)).toBeUndefined();
});
