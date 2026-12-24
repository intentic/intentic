import { resetSandboxScope } from "@intentic/extension-api";
import type { WorkspaceDerived } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// The rpc client builds a link at import time, so the daemon call is the seam: the predicates are pure, and what the
// module remembers is asserted through it.
const derived = jest.fn();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ workspace: { derived, derive: jest.fn() } }) }));

const { derivedIsOnlyView, mayHaveDerivedText, readDerivedText } = await import("./derivedText");
const { rememberedDerivedText } = await import("./derivedCache");

const shadow = (path: string, content: string): WorkspaceDerived => ({
    present: true,
    path,
    content,
    deriver: `docx v1`,
    notes: [],
    tokens: 10,
    truncated: false,
    stale: false,
    state: `idle`,
});

describe("what a tab remembers of the renderings it has read", () => {
    beforeEach(() => {
        resetSandboxScope();
        derived.mockReset();
    });

    // The point of the whole cache: the second open of a file has an answer before the daemon is asked for one, so
    // nothing is rendered again and no spinner claims otherwise.
    test("a read is kept, so the next open has it before the daemon answers", async () => {
        derived.mockResolvedValue(shadow(`docs/spec.docx`, `# Quarterly plan`));
        expect(rememberedDerivedText(`docs/spec.docx`)).toBeUndefined();
        await readDerivedText(`docs/spec.docx`);
        expect(derived).toHaveBeenCalledWith({ path: `docs/spec.docx` });
        expect(rememberedDerivedText(`docs/spec.docx`)?.path).toBe(`docs/spec.docx`);
    });

    // Bounded by bytes: a session that opens a hundred documents must not carry all of them.
    test("the oldest are dropped once the kept text passes the cap", async () => {
        const big = `x`.repeat(1024 * 1024 + 1);
        for (const name of [`a`, `b`, `c`, `d`, `e`]) {
            derived.mockResolvedValue(shadow(`${name}.docx`, big));
            await readDerivedText(`${name}.docx`);
        }
        // Four 1 MiB shadows fill the 4 MiB budget; the fifth read is what pushes the first one out.
        expect(rememberedDerivedText(`a.docx`)).toBeUndefined();
        expect(rememberedDerivedText(`e.docx`)?.path).toBe(`e.docx`);
    });

    // Paths collide across sandboxes, so a remembered shadow would otherwise describe another workspace's file.
    test("switching sandboxes drops all of them", async () => {
        derived.mockResolvedValue(shadow(`docs/spec.docx`, `# Quarterly plan`));
        await readDerivedText(`docs/spec.docx`);
        resetSandboxScope();
        expect(rememberedDerivedText(`docs/spec.docx`)).toBeUndefined();
    });
});

// A notebook is JSON to the viewer, unreadable to a person.
test("text is offered for what a reader cannot read as it is, and opened on where there is no other view", () => {
    const reading = (path: string, kind: Parameters<typeof mayHaveDerivedText>[1]) => [mayHaveDerivedText(path, kind), derivedIsOnlyView(path, kind)];
    expect(reading(`docs/spec.pdf`, `viewer`)).toEqual([true, false]);
    expect(reading(`release.tar.gz`, `binary`)).toEqual([true, true]);
    expect(reading(`huge.pdf`, `too-large`)).toEqual([true, true]);
    expect(reading(`analysis.ipynb`, `code`)).toEqual([true, false]);
    expect(reading(`src/index.ts`, `code`)).toEqual([false, false]);
    expect(reading(`empty.pdf`, `empty`)).toEqual([false, false]);
    expect(reading(`.intentic/secrets/auth/claude.json`, `locked`)).toEqual([false, false]);
});
