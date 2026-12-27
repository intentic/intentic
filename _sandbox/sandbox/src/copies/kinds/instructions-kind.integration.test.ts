import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { instructionsKind } from "./instructions-kind.js";
import { carry, itemOf, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";

afterEach(removeSandboxes);

const ID = "instructions:AGENTS.md";
const NOTE = (name: string) => `<!-- intentic:project:start -->\nThe project is ${name}.\n<!-- intentic:project:end -->`;

const told = async (texts: Readonly<Record<string, string>>): Promise<TestSandbox> => {
    const sandbox = await sandboxAt();
    for (const [path, text] of Object.entries(texts)) {
        await mkdir(dirname(join(sandbox.work, path)), { recursive: true });
        await writeFile(join(sandbox.work, path), text);
    }
    return sandbox;
};
const read = async (sandbox: TestSandbox, path = "AGENTS.md") => await readFile(join(sandbox.work, path), "utf8").catch(() => undefined);

test("the owner's words arrive and the note about each sandbox's own project folder stays where it is", async () => {
    const from = await told({ "AGENTS.md": `# House rules\n\nBe brief.\n\n${NOTE("shop")}\n` });
    const to = await told({ "AGENTS.md": `Mine.\n\n${NOTE("garden")}\n` });
    const [source, target] = [instructionsKind(from.services), instructionsKind(to.services)];
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("changed");

    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await again()).toEqual(placed);
    expect(await read(to)).toBe(`# House rules\n\nBe brief.\n\n${NOTE("garden")}\n`);
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");

    await takeBack(target, ID, placed);
    expect(await read(to)).toBe(`Mine.\n\n${NOTE("garden")}\n`);
});

test("new here, it is taken out again by its undo; a file with nothing of the owner's in it is not listed", async () => {
    const from = await told({ "AGENTS.md": "Be brief.\n", ".intentic/config/safety.md": "Ask before paying.\n" });
    const to = await told({ "AGENTS.md": `${NOTE("garden")}\n` });
    const [source, target] = [instructionsKind(from.services), instructionsKind(to.services)];
    expect(await itemOf(target, ID)).toBe(undefined);

    const safety = await carry(source, { kind: target, at: to }, "instructions:safety");
    expect(await read(to, ".intentic/config/safety.md")).toBe("Ask before paying.\n");
    await takeBack(target, "instructions:safety", safety.placed);
    expect(await read(to, ".intentic/config/safety.md")).toBe(undefined);
});
