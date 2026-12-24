import { freshImport, stubGlobal } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";

// Declared before the mocked imports below, which read them at import time.
const active = { sandboxId: undefined as string | undefined };
const stored = new Map<string, string>();

// The factory is synchronous: a jest.mock factory runs in place, and awaiting inside one that replaces a module
// already in this file's graph never returns.
jest.doMock("../../../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ activeSandboxId: ref<string | undefined>(active.sandboxId) }),
}));

stubGlobal(`localStorage`, {
    getItem: (key: string): string | null => stored.get(key) ?? null,
    setItem: (key: string, value: string): void => void stored.set(key, value),
    removeItem: (key: string): void => void stored.delete(key),
});

import { boxIsYours, commitMessage, fillCommitMessage, followFilledMessage, nameCommitAfter, namedAfter } from "./commitMessage";

describe(`the commit box`, () => {
    beforeEach(() => {
        commitMessage.value = ``;
        nameCommitAfter(undefined);
    });

    test(`a fill replaces its own last line or a blank, and putting the chip out takes it back`, () => {
        nameCommitAfter(`agent-1`);
        commitMessage.value = `  \n `;
        fillCommitMessage(`fix: cascading markers`);
        expect([commitMessage.value, boxIsYours.value]).toEqual([`fix: cascading markers`, false]);
        // Moving to another session is one gesture: the last chip's line stays fillable.
        nameCommitAfter(`agent-2`);
        fillCommitMessage(`feat: add chat tab icons`);
        expect(commitMessage.value).toBe(`feat: add chat tab icons`);

        nameCommitAfter(undefined);
        expect([commitMessage.value, namedAfter.value]).toEqual([``, undefined]);
    });

    test.each([[`typed`, `chore: my own subject`], [`edited from a fill`, `fix: cascading markers in the tree`]])(
        `a message %s is the reader's: no fill or clear touches it until the box is emptied`,
        (_, own) => {
            fillCommitMessage(`fix: cascading markers`);
            commitMessage.value = own;
            expect(boxIsYours.value).toBe(true);
            fillCommitMessage(`feat: add chat tab icons`);
            nameCommitAfter(undefined);
            expect(commitMessage.value).toBe(own);

            commitMessage.value = ``;
            fillCommitMessage(`feat: add chat tab icons`);
            expect(commitMessage.value).toBe(`feat: add chat tab icons`);
        },
    );

    // The chip lights before the drafted sentence exists; a one-shot fill on the click alone would miss it.
    test(`follows a lit chip's message as it is written, reworded and withdrawn, but never over typed text`, async () => {
        const message = ref<string | undefined>(undefined);
        followFilledMessage(message);
        for (const next of [`fix: cascading markers`, `fix: cascading markers and their counts`, undefined]) {
            message.value = next;
            await nextTick();
            expect(commitMessage.value).toBe(next ?? ``);
        }
        commitMessage.value = `chore: my own subject`;
        message.value = `fix: cascading markers`;
        await nextTick();
        expect(commitMessage.value).toBe(`chore: my own subject`);
    });
});

// A reload is a fresh module instance reading what the last one left; this re-imports the module rather than reaching
// into the live singleton.
describe(`the commit box after a reload`, () => {
    type Box = typeof import("./commitMessage");
    const load = (): Promise<Box> => freshImport<Box>("./commitMessage", import.meta.url);

    beforeEach(() => {
        stored.clear();
        active.sandboxId = `sandbox-1`;
    });
    // Resets for suites after this one, which run with no active sandbox.
    afterAll(() => {
        active.sandboxId = undefined;
    });

    const filled = (box: Box): void => box.fillCommitMessage(`fix: cascading markers`);
    const typed = (text: string) => (box: Box): void => void (box.commitMessage.value = text);
    test.each([
        [`a line the chip filed is still the chip's`, [filled], `fix: cascading markers`, `feat: next`],
        [`a typed line is still the reader's`, [typed(`chore: mine`)], `chore: mine`, `chore: mine`],
        [`a filled line the reader edited is theirs`, [filled, typed(`fix: markers`)], `fix: markers`, `fix: markers`],
        [`whitespace is not carried`, [typed(`chore: mine`), typed(`\n`)], ``, `feat: next`],
    ])(`%s`, async (_, steps, back, afterFill) => {
        const before = await load();
        for (const step of steps) {
            step(before);
        }
        await nextTick();
        const after = await load();
        expect(after.commitMessage.value).toBe(back);
        after.fillCommitMessage(`feat: next`);
        expect(after.commitMessage.value).toBe(afterFill);
    });
});
