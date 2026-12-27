import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";
import { skillKind } from "./skill-kind.js";

afterEach(removeSandboxes);

const TEXT = (body: string) => `---\nname: notes\ndescription: How notes are kept\n---\n\n${body}\n`;
const OWN = ".intentic/config/skills/notes";
const LOADED = ".agents/skills/notes";

const holding = async (files: Readonly<Record<string, string>>): Promise<TestSandbox> => {
    const sandbox = await sandboxAt();
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(sandbox.work, path)), { recursive: true });
        await writeFile(join(sandbox.work, path), text);
    }
    return sandbox;
};
const read = async (sandbox: TestSandbox, path: string) => await readFile(join(sandbox.work, path), "utf8").catch(() => undefined);

test("a skill written on the page arrives with its files, and off where it was off", async () => {
    const from = await holding({
        [`${OWN}/SKILL.md`]: TEXT("Theirs."),
        [`${OWN}/scripts/note.sh`]: "echo note\n",
        [`${LOADED}/SKILL.md`]: TEXT("Theirs."),
    });
    const off = await holding({ [`${OWN}/SKILL.md`]: TEXT("Theirs.") });
    const to = await holding({});
    const [source, target] = [skillKind(from.services), skillKind(to.services)];
    expect(await source.list(LISTING)).toHaveLength(1);
    const { placed, again } = await carry(source, { kind: target, at: to }, "skill:notes");
    expect(await again()).toEqual(placed);
    expect(await read(to, `${OWN}/scripts/note.sh`)).toBe("echo note\n");
    expect(await read(to, `${LOADED}/SKILL.md`)).toContain("Theirs.");
    expect(stateOf((await itemOf(source, "skill:notes"))!, await itemOf(target, "skill:notes"))).toBe("same");
    expect(stateOf((await itemOf(skillKind(off.services), "skill:notes"))!, await itemOf(target, "skill:notes"))).toBe("changed");

    await takeBack(target, "skill:notes", placed);
    expect(await target.list(LISTING)).toEqual([]);
    expect(await read(to, `${LOADED}/SKILL.md`)).toBe(undefined);

    await carry(skillKind(off.services), { kind: target, at: to }, "skill:notes", { job: "second" });
    expect(await read(to, `${OWN}/SKILL.md`)).toContain("Theirs.");
    expect(await read(to, `${LOADED}/SKILL.md`)).toBe(undefined);
});

test("a dropped-in folder replaces the one of its name here, which comes back whole", async () => {
    const from = await holding({ [`${LOADED}/SKILL.md`]: TEXT("Theirs."), [`${LOADED}/extra.md`]: "more\n" });
    const to = await holding({ [`${OWN}/SKILL.md`]: TEXT("Ours."), [`${OWN}/ours.md`]: "ours\n", [`${LOADED}/SKILL.md`]: TEXT("Ours.") });
    const [source, target] = [skillKind(from.services), skillKind(to.services)];
    const { placed, again } = await carry(source, { kind: target, at: to }, "skill:notes");
    await again();
    expect(await read(to, `${LOADED}/extra.md`)).toBe("more\n");
    expect(await read(to, `${OWN}/SKILL.md`)).toBe(undefined);
    expect(stateOf((await itemOf(source, "skill:notes"))!, await itemOf(target, "skill:notes"))).toBe("same");
    await takeBack(target, "skill:notes", placed);
    expect(await read(to, `${OWN}/ours.md`)).toBe("ours\n");
    expect(await read(to, `${LOADED}/SKILL.md`)).toBe(TEXT("Ours."));
    expect(await read(to, `${LOADED}/extra.md`)).toBe(undefined);
});

test("what a connection taught is not listed, and its name is left alone here", async () => {
    const from = await holding({ [`${LOADED}/SKILL.md`]: TEXT("Theirs.") });
    const to = await holding({ [`${LOADED}/SKILL.md`]: TEXT("Ours.") });
    await to.services.capabilities.upsert({ id: "notes", kind: "mcp", config: { url: "https://notes.test" } });
    expect(await skillKind(to.services).list(LISTING)).toEqual([]);
    await expect(carry(skillKind(from.services), { kind: skillKind(to.services), at: to }, "skill:notes")).rejects.toThrow(
        "A connection here teaches agents",
    );
    expect(await read(to, `${LOADED}/SKILL.md`)).toBe(TEXT("Ours."));
});
