import {
    cleanBreakingNote,
    cleanCommitSubject,
    cleanReleaseNote,
    collectRepoDiff,
    fallbackBreakingNote,
    markSubjectBreaking,
    MAX_NOTE_LENGTH,
    MAX_SUBJECT_LENGTH,
    parsableMessage,
    type RepoDiff,
    sizedCommitMessagePrompt,
} from "./commit-message.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";

// Over real repositories: what the prompt describes must be what the commit will hold.

const said = ({ summary, blocks }: RepoDiff): string => [summary, ...blocks.map(({ text }) => text)].join("\n");
const promptOf = (diffs: readonly RepoDiff[], room = Number.POSITIVE_INFINITY): string => sizedCommitMessagePrompt(room, diffs);
const diffOf = (...files: readonly (readonly [path: string, text: string])[]): RepoDiff => ({
    repo: "root",
    subjects: [],
    summary: "",
    blocks: files.map(([path, text]) => ({ path, text })),
});

test("describes the claimed paths alone, new files with them and ignored ones left out, by the names people gave them", async () => {
    const dir = await newRepo(await tempDir(), { ".gitignore": ".env*\n", "a.txt": "one\n", "łąd.md": "one\n", "b.txt": "b\n" });
    await write(dir, { "a.txt": "claimed\n", "łąd.md": "przepisany\n", "b.txt": "somebody else's\n", "ślad.txt": "brand new\n", ".env": "SECRET=x\n", "theirs.txt": "theirs\n" });
    const diff = await collectRepoDiff("root", dir, { paths: ["a.txt", "łąd.md", "ślad.txt", ".env"] });
    expect(diff.subjects).toEqual(["init"]);
    expect(diff.blocks.map(({ path }) => path)).toEqual(["a.txt", "łąd.md", "ślad.txt"]);
    for (const shown of ["M\ta.txt", "+claimed", "+przepisany", "A\tślad.txt", "brand new"]) {
        expect(said(diff)).toContain(shown);
    }
    expect(said(diff)).not.toMatch(/somebody else|SECRET|theirs/u);
});

test("describes work still on its branch between two commits, whatever the worktree holds", async () => {
    const dir = await newRepo(await tempDir());
    const tip = await commit(dir, { "readme.md": "on the branch\n" });
    await write(dir, { "readme.md": "in the tree\n", "new.txt": "new\n" });
    const diff = await collectRepoDiff("root", dir, { paths: ["readme.md", "new.txt"], between: [`${tip}~1`, tip] });
    expect(said(diff)).toContain("+on the branch");
    expect(said(diff)).not.toMatch(/in the tree|new\.txt/u);
});

test("a repository with no commit yet still names its files", async () => {
    const dir = await tempDir();
    await sh(dir, "init", "-q");
    await write(dir, { "a.txt": "one\n" });
    const diff = await collectRepoDiff("root", dir, { paths: ["a.txt"] });
    expect(diff).toMatchObject({ subjects: [], blocks: [{ path: "a.txt" }] });
});

test("the patch budget goes round the files, so a small change survives a huge one, a generated one costs none, and a cut says so", () => {
    const huge = "line of noise\n".repeat(20_000);
    const prompt = promptOf([diffOf(["aaa.txt", huge], ["package-lock.json", '"resolved":"noise"\n'.repeat(400)], ["scripts/build/emit.mjs", "the change itself"]), diffOf(["b.txt", "in the other repository"])]);
    expect(prompt.length).toBeLessThan(60_000);
    for (const shown of ["line of noise", "diff truncated", "the change itself", "in the other repository", "package-lock.json: generated file"]) {
        expect(prompt).toContain(shown);
    }
    expect(prompt).not.toContain(`"resolved"`);
});

test.each([20_000, 1_000])("a room the full prompt does not fit clips a patch of %d lines and keeps the rules", (lines) => {
    const diffs = [diffOf(["big.ts", "const x = 1;\n".repeat(lines)], ["small.ts", "y"])];
    const full = promptOf(diffs);
    expect(promptOf(diffs, full.length)).toBe(full);
    const room = Math.floor(full.length * 0.7);
    const sized = promptOf(diffs, room);
    expect(sized.length).toBeLessThanOrEqual(room);
    expect(sized.length).toBeGreaterThan(room - 200);
    expect(sized).toContain("Reply with the message itself.");
});

// Each is a real reply or a real commit-msg refusal.
test.each([
    // Packaging a cheap model adds.
    ["```text\nfeat: add autofill\n```", "feat: add autofill"],
    [`"feat: add autofill"`, "feat: add autofill"],
    ["Subject: feat: add autofill", "feat: add autofill"],
    ["   \n\n- feat: add autofill\n", "feat: add autofill"],
    // Both headed a commit on main on 2026-12-24.
    ["refactor(agents): route provider health to standing-pick</think>I need to give you exactly what you", "refactor(agents): route provider health to standing-pick"],
    ["fix(land): count partial removals as files removed</arg_value>", "fix(land): count partial removals as files removed"],
    ["Sure! Here's the commit message:\nfix: stop the picker\n\n- drops the sort", "fix: stop the picker"],
    ["Release-Note: Your models stay put.\nBreaking-Note: x\nfeat: ordered model picker", "feat: ordered model picker"],
    [`fix: don't drop the "all" flag`, `fix: don't drop the "all" flag`],
    ["```\n```", ""],
    // Rules a commit-msg hook refuses.
    ["Feat(ui):  Redesign the access view...", "feat(ui): redesign the access view"],
    ["fix: STOP THE PICKER", "fix: stop the picker"],
    ["Fix!(api):  Drop the legacy token route.", "fix(api)!: drop the legacy token route"],
    ["feat!(git)!: bulk verbs", "feat(git)!: bulk verbs"],
    // A name keeps its spelling, in backticks where it leads; an ordinary word is lowered.
    ["feat(access): StatusBadge on the roster", "feat(access): `StatusBadge` on the roster"],
    ["fix(api): API tokens expire", "fix(api): `API` tokens expire"],
    ["style(ui): Ui.inputSm, applied", "style(ui): `Ui.inputSm`, applied"],
    ["fix(ui): A11y labels on the roster", "fix(ui): a11y labels on the roster"],
    ["perf: resolveRoleModels() no longer sorts", "perf: resolveRoleModels() no longer sorts"],
    ["feat(access): show StatusBadge on the roster", "feat(access): show StatusBadge on the roster"],
])("the subject of %j is %j", (reply, subject) => {
    expect(cleanCommitSubject(reply)).toBe(subject);
});

// Every conventional parser reads these as "subject/type may not be empty", whoever typed them; any other fault is the
// hook's to name, since which rules a repository enforces is not known here.
test.each([
    ["feat!(git): bulk verbs\n\nRelease-Note: You can.", "feat(git)!: bulk verbs\n\nRelease-Note: You can."],
    ["feat(git):bulk verbs", "feat(git): bulk verbs"],
    ["update!(api): drop the route", "update(api)!: drop the route"],
    ...["Feat(git): Bulk verbs take a scope.", "http://host is down again", "Merge branch 'main' into topic", "feat(git):", ""].map((same) => [same, same]),
])("the message %j is committed as %j", (message, committed) => {
    expect(parsableMessage(message!)).toBe(committed!);
});

test("an over-long subject or note is cut where a word ends, the note marked as cut", () => {
    const sentence = "show the StatusBadge on the member roster and on expired tokens, with invite and mint controls sized to match, and truncated counts instead of numeric totals";
    const subject = cleanCommitSubject(`feat(access): ${sentence}`);
    const note = cleanBreakingNote(`feat!: x\n\nBreaking-Note: ${sentence}, ${sentence}`);
    expect(subject.length).toBeLessThanOrEqual(MAX_SUBJECT_LENGTH);
    expect(note.length).toBeLessThanOrEqual(MAX_NOTE_LENGTH);
    expect(note.endsWith("…")).toBe(true);
    for (const [cut, whole] of [[subject, `feat(access): ${sentence}`], [note.slice(0, -1), `${sentence}, ${sentence}`]] as const) {
        expect(whole.startsWith(cut)).toBe(true);
        expect(whole.slice(cut.length)).toMatch(/^[\s\p{P}]/u);
    }
});

test("each note is read from its own trailer, and empty where the model wrote none", () => {
    const reply = `feat!: retire the picker\n\nBreaking-Note: "The old picker is gone."\nrelease-note: The picker is simpler.`;
    expect([cleanReleaseNote(reply), cleanBreakingNote(reply)]).toEqual(["The picker is simpler.", "The old picker is gone."]);
    expect([cleanReleaseNote("fix: x"), cleanBreakingNote("fix: x")]).toEqual(["", ""]);
});

test("a removal from the wire contract is marked on the subject whatever the model wrote, and named when it wrote no note", () => {
    expect(
        ["feat: retire it", "fix(contract)!: recut it", "feat!(git): bulk verbs", "retire the picker"].map(markSubjectBreaking),
    ).toEqual(["feat!: retire it", "fix(contract)!: recut it", "feat(git)!: bulk verbs", "retire the picker"]);
    expect(fallbackBreakingNote(["OriginAgentSchema.properties.body", "OriginAgentSchema.properties.title", "AgentEventSchema.oneOf[3]"])).toContain(
        "under OriginAgentSchema, AgentEventSchema.",
    );
    expect(fallbackBreakingNote(Array.from({ length: 40 }, (_, index) => `Schema${String(index)}.x`)).length).toBeLessThanOrEqual(MAX_NOTE_LENGTH);
});
