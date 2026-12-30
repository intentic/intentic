// Whether a delta is in the tree already, where its patch cannot say: text that repeats itself lets one patch apply and
// un-apply alike, so a land reads the file's content instead (patch/read-delta.ts).
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { landAgent } from "../land.js";
import { outstandingConflicts } from "../patch/outstanding-conflicts.js";
import { commitFiles, headOf, landConversation, landWorkspace, lines, read, sh, write } from "./land-workspace.testing.js";

// Every block ends in the same three lines, the context a patch is placed by.
const block = (name: string, said = name): string => `test "${name}" {\n    let out = run("echo ${said}")\n    if out != "${said}" {\n        fail(out)\n    }\n}\n\n`;
const suite = (...blocks: readonly string[]): string => `use terminals\n\n${block("opens")}${blocks.join("")}/// A container's shell is its own.\n${block("container")}`;
const ONCE = suite(block("closes"));
const TWICE = suite(block("closes"), block("closes"));

// 2026-12-30: a repair that took a doubled test out again read as landed at its turn's end, since putting a third copy in
// would have fitted too. Nothing was written, nothing was saved, and the main line kept both.
test("taking out one of two equal blocks is held by a measure, not called landed, and a land takes it out", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "suite.txt": TWICE });
    await write(cwd, { "suite.txt": ONCE });

    const measured = await landAgent(worktrees, entry, "measure");
    expect({ landed: measured.landed, held: measured.held, tip: measured.repos[0]?.landedTip }).toEqual({ landed: false, held: true, tip: undefined });

    // The main line's own edits elsewhere in the file change nothing about that.
    await commitFiles(work, { "suite.txt": `${TWICE}\n// the main line's\n` });
    expect(await landAgent(worktrees, entry, "measure")).toMatchObject({ landed: false, held: true });

    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: true, changed: true });
    expect(await read(work, "suite.txt")).toBe(`${ONCE}\n// the main line's\n`);
});

// 2026-12-30: a child's test reached its parent's checkout by the main line, and each of its lands after that wrote it
// there again.
test.each(["check", "merge", "measure"] as const)("a block the tree holds already is not written a second time by a %s", async (mode) => {
    const { work, worktrees, cwd, entry } = await landConversation({ "suite.txt": suite() });
    const tip = await commitFiles(cwd, { "suite.txt": ONCE });
    await commitFiles(work, { "suite.txt": ONCE }, "the same work, by hand");

    const result = await landAgent(worktrees, entry, mode);

    expect({ landed: result.landed, held: result.held, conflicts: result.conflicts, tip: result.repos[0]?.landedTip }).toEqual({ landed: true, held: undefined, conflicts: undefined, tip });
    expect(await read(work, "suite.txt")).toBe(ONCE);
    expect(await sh(work, "status", "--porcelain")).toBe("");
});

test("what is new lands beside what the tree holds already, in the same file and in others", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "suite.txt": suite(), "app.ts": lines(), "notes.md": lines() });
    const there = { "suite.txt": ONCE, "app.ts": lines({ 1: "AGENT" }) };
    await commitFiles(work, there, "the same work, by hand");
    await write(cwd, { ...there, "suite.txt": `${ONCE}// new\n`, "notes.md": lines({ 6: "NEW" }) });

    expect(await landAgent(worktrees, entry, "measure")).toMatchObject({ landed: false, held: true });
    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: true, changed: true });
    expect([await read(work, "suite.txt"), await read(work, "app.ts"), await read(work, "notes.md")]).toEqual([`${ONCE}// new\n`, lines({ 1: "AGENT" }), lines({ 6: "NEW" })]);
});

test("a removal lands beside an edit of the same file the tree holds already", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "suite.txt": `${TWICE}${lines()}` });
    await commitFiles(work, { "suite.txt": `${TWICE}${lines({ 9: "AGENT" })}` }, "part of the same work, by hand");
    await write(cwd, { "suite.txt": `${ONCE}${lines({ 9: "AGENT" })}` });

    expect(await landAgent(worktrees, entry, "measure")).toMatchObject({ landed: false, held: true });
    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: true, changed: true });
    expect(await read(work, "suite.txt")).toBe(`${ONCE}${lines({ 9: "AGENT" })}`);
});

test("a child's block its parent's checkout holds already is not written there a second time", async () => {
    const { worktrees } = await landWorkspace({ "suite.txt": suite(), "app.ts": lines() });
    const { cwd: parent } = await worktrees.ensure("p1", []);
    const cut = await headOf(parent);
    const child = (await worktrees.ensure("c1", [], [{ repo: "root", base: cut }])).cwd;
    await write(child, { "suite.txt": ONCE, "app.ts": lines({ 1: "AGENT" }), "new.ts": "new\n" });
    await write(parent, { "suite.txt": ONCE, "app.ts": lines({ 1: "AGENT" }) });

    const entry = isolatedAgent([{ repo: "root", base: cut }], { id: "c1" });
    expect(await landAgent(worktrees, entry, "check", "outstanding", "p1")).toMatchObject({ landed: true, changed: true });
    expect([await read(parent, "suite.txt"), await read(parent, "app.ts"), await read(parent, "new.ts")]).toEqual([ONCE, lines({ 1: "AGENT" }), "new\n"]);
});

// The patch fits the other copy, which the work never touched.
test("an edit to a block the tree has changed is a clash, never written into the block's twin", async () => {
    const twins = (second: string): string => suite(block("twin"), second);
    const { work, worktrees, cwd, entry } = await landConversation({ "suite.txt": twins(block("twin")) });
    await write(cwd, { "suite.txt": twins(block("twin", "agent")) });
    const main = twins(block("twin", "main"));
    await commitFiles(work, { "suite.txt": main });

    for (const mode of ["measure", "check"] as const) {
        const result = await landAgent(worktrees, entry, mode);
        expect(result.landed).toBe(false);
        expect(result.conflicts).toEqual([{ repo: "root", paths: [{ path: "suite.txt", reason: "diverged" }], clean: 0, mainBranch: "main" }]);
        expect(await outstandingConflicts(worktrees, entry)).toEqual(result.conflicts ?? []);
    }
    expect(await read(work, "suite.txt")).toBe(main);
});

// A mode is no line of text: its patch fits both ways always.
test("a script made executable is held by a measure until the tree's is, and a land makes it so", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "run.sh": "#!/bin/sh\n" });
    await sh(cwd, "update-index", "--chmod=+x", "run.sh");
    await sh(cwd, "commit", "-q", "-m", "executable");

    expect(await landAgent(worktrees, entry, "measure")).toMatchObject({ landed: false, held: true });
    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: true, changed: true });
    expect((await stat(join(work, "run.sh"))).mode & 0o111).not.toBe(0);
    expect(await landAgent(worktrees, entry, "measure")).toMatchObject({ landed: true });
});

test("a file renamed on the branch takes the main line's edit of it along", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "suite.txt": ONCE });
    await sh(cwd, "mv", "suite.txt", "renamed.txt");
    await write(cwd, { "renamed.txt": `${ONCE}// the agent's\n` });
    await commitFiles(work, { "suite.txt": `// the main line's\n${ONCE}` });

    expect(await landAgent(worktrees, entry)).toMatchObject({ landed: true, changed: true });
    expect(await read(work, "renamed.txt")).toBe(`// the main line's\n${ONCE}// the agent's\n`);
    expect(await sh(work, "status", "--porcelain")).toBe("D suite.txt\n?? renamed.txt");
});

// Landed as new and not committed yet, so git's own index of the tree does not know the file.
test("a turn's edit to a file its last land left untracked goes in", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "suite.txt": TWICE });
    const first = await landAgent(worktrees, entry);
    await write(cwd, { "suite.txt": ONCE });
    const later = isolatedAgent(first.repos);
    expect(await landAgent(worktrees, later, "measure")).toMatchObject({ landed: false, held: true });
    expect(await landAgent(worktrees, later)).toMatchObject({ landed: true, changed: true });
    expect(await read(work, "suite.txt")).toBe(ONCE);
    expect(await sh(work, "diff", "--cached", "--name-only")).toBe("");
});
