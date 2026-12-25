import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_FILE } from "@intentic/constants";
import { convergeProjectNote, dropProjectNote } from "./project-note.js";

// Against a real workspace root on disk: the file is the owner's, and what this may never do is lose a byte of it.

const NAME = "my-app";
const EARLIER = "<!-- intentic:project:start -->\n## Old wording\n<!-- intentic:project:end -->";

let root = "";
const file = (): string => join(root, MEMORY_FILE);
const text = async (): Promise<string> => readFile(file(), "utf8");
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "project-note-"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

test("the note is added after the owner's own rules, and a boot that finds it current leaves the file untouched", async () => {
    await writeFile(file(), "# House rules\n\nTabs, never spaces.\n");
    expect(await convergeProjectNote(root, NAME)).toBe(true);
    const noted = await text();
    expect(noted).toStartWith("# House rules\n\nTabs, never spaces.\n\n<!-- intentic:project:start -->\n");
    expect(noted).toContain(join(root, NAME));
    const before = await stat(file());
    expect(await convergeProjectNote(root, NAME)).toBe(false);
    expect((await stat(file())).mtimeMs).toBe(before.mtimeMs);
});

test("an earlier release's note is replaced in place, the owner's lines around it kept", async () => {
    await writeFile(file(), `# House rules\n\n${EARLIER}\n\nAdded by the owner after it.\n`);
    expect(await convergeProjectNote(root, NAME)).toBe(true);
    const noted = await text();
    expect(noted).not.toContain("Old wording");
    expect(noted).toStartWith("# House rules\n\n<!-- intentic:project:start -->\n");
    expect(noted).toEndWith("\n<!-- intentic:project:end -->\n\nAdded by the owner after it.\n");
});

test.each([
    ["between the owner's lines", `# Rules\n\n${EARLIER}\n\nAfter it.\n`, "# Rules\n\nAfter it.\n"],
    ["alone", `${EARLIER}\n`, ""],
    ["last", `# Rules\n\n${EARLIER}\n`, "# Rules\n"],
    ["first", `${EARLIER}\n\n# Rules\n`, "# Rules\n"],
])("a sandbox with no project folder drops the note standing %s, and nothing else", async (_where, before, after) => {
    await writeFile(file(), before);
    expect(await dropProjectNote(root)).toBe(true);
    expect(await text()).toBe(after);
    expect(await dropProjectNote(root)).toBe(false);
});

test("dropping writes nothing where there is no whole note: no file, none in it, or one whose end was deleted", async () => {
    expect(await dropProjectNote(root)).toBe(false);
    await expect(stat(file())).rejects.toThrow("ENOENT");
    for (const owners of ["# House rules\n", "<!-- intentic:project:start -->\n## Old wording\n\n# The owner's own rules\n"]) {
        await writeFile(file(), owners);
        expect(await dropProjectNote(root)).toBe(false);
        expect(await text()).toBe(owners);
    }
});
