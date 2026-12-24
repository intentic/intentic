import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { freezeSession } from "../../../../sessions/session-freeze.js";
import { dropSession, markSession } from "./session-mark.js";

// Claude Code writes the prompt into its session file before it sends anything (measured 2026-12-24), so a turn called
// back in between has left words there. Integration suite: real files.

const roots: string[] = [];
afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const line = (text: string): string => `${JSON.stringify({ type: "user", uuid: randomUUID(), message: { content: text } })}\n`;

const storeWith = async (lines: readonly string[]) => {
    const store = await mkdtemp(join(tmpdir(), "session-mark-"));
    roots.push(store);
    const project = join(store, "projects", "-work");
    await mkdir(project, { recursive: true });
    const session = randomUUID();
    const file = join(project, `${session}.jsonl`);
    await writeFile(file, lines.join(""));
    return { store, project, session, file };
};

test("what a called-back turn wrote into its session is taken out again, and what stood before it stays", async () => {
    const before = [line("fix the login bug"), line("done")];
    const { store, session, file } = await storeWith(before);
    const restore = await markSession(store, session);
    await appendFile(file, line("on the wrong account"));
    await restore();
    expect(await readFile(file, "utf8")).toBe(before.join(""));
});

test("a session the sweep had compressed is measured whole, and put back whole", async () => {
    const before = Array.from({ length: 400 }, (_, index) => line(`step ${index} ${"x".repeat(40)}`));
    const { store, session, file } = await storeWith(before);
    await freezeSession(session, [{ path: file, seen: await stat(file) }], Date.now() + 1);
    const restore = await markSession(store, session);
    await appendFile(file, line("on the wrong account"));
    await restore();
    expect(await readFile(file, "utf8")).toBe(before.join(""));
});

test("a file rewritten since is not cut at a length that was another file's", async () => {
    const { store, session, file } = await storeWith([line("one")]);
    const restore = await markSession(store, session);
    // The old one kept aside, so the filesystem cannot hand its number to the new one.
    await rename(file, `${file}.old`);
    const rewritten = [line("one, compacted"), line("two")].join("");
    await writeFile(file, rewritten);
    await restore();
    expect(await readFile(file, "utf8")).toBe(rewritten);
});

test("a session with no file yet has nothing to put back", async () => {
    const { store } = await storeWith([]);
    await expect((await markSession(store, randomUUID()))()).resolves.toBeUndefined();
});

test("a session the turn itself opened goes whole, and no other does", async () => {
    const { store, project, session, file } = await storeWith([line("the wrong account")]);
    await mkdir(join(project, session, "subagents"), { recursive: true });
    const other = join(project, `${randomUUID()}.jsonl`);
    await writeFile(other, line("another conversation"));
    await dropSession(store, session);
    expect(await stat(file).catch(undefinedIfMissing)).toBeUndefined();
    expect(await stat(join(project, session)).catch(undefinedIfMissing)).toBeUndefined();
    expect(await readFile(other, "utf8")).toContain("another conversation");
});
