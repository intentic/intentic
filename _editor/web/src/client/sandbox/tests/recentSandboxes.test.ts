// Which sandbox opens when nothing names one: the one the person used last on any computer, else the only one there is,
// else none, never the first of a list in the order they were made.
import "@intentic/testing/dom";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { nextTick, ref } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { followUseVisibility, noteUsed, recentSandboxes, sandboxToOpen } from "../recentSandboxes";

const ran = (id: string) => sandboxSummary({ id, lastSeenAt: `2026-12-27T00:00:00.000Z` });
const neverRan = (id: string) => sandboxSummary({ id });

beforeEach(() => {
    recentSandboxes.value = [];
});

describe(`the sandbox to open when nothing names one`, () => {
    it.each([
        { of: `the one used last, wherever it stands on the list`, rows: [ran(`oldest`), ran(`b`), ran(`c`)], recent: [`c`, `b`], opens: `c` },
        { of: `the one used before it once that is gone`, rows: [ran(`oldest`), ran(`b`)], recent: [`gone`, `b`], opens: `b` },
        { of: `the only one`, rows: [ran(`a`)], recent: [], opens: `a` },
        { of: `the only one that ever ran`, rows: [neverRan(`setup`), ran(`a`)], recent: [], opens: `a` },
        { of: `none of several nobody is known to have used`, rows: [ran(`oldest`), ran(`b`)], recent: [], opens: undefined },
        { of: `none of several where one that never ran was picked last`, rows: [ran(`a`), ran(`b`), neverRan(`setup`)], recent: [`setup`], opens: undefined },
        { of: `the setup to finish where nothing ever ran`, rows: [neverRan(`setup`)], recent: [], opens: `setup` },
        { of: `none of none`, rows: [], recent: [`a`], opens: undefined },
    ])(`is $of`, ({ rows, recent, opens }) => {
        expect(sandboxToOpen(rows, recent)).toBe(opens);
    });
});

describe(`what the person used last`, () => {
    it(`keeps a few, the latest first, each once`, () => {
        for (const id of [`a`, `b`, `c`, `d`, `e`, `f`, `g`, `b`]) {
            noteUsed(id);
        }
        expect(recentSandboxes.value).toEqual([`b`, `g`, `f`, `e`, `d`, `c`]);
    });

    it(`is not a sandbox opened by its address alone, which no other computer could look up`, () => {
        noteUsed(`https://sandbox-1.sbx.example.dev`);
        expect(recentSandboxes.value).toEqual([]);
    });

    it(`is not what a page nobody looks at is on, until it is come back to`, async () => {
        const onScreen = ref(true);
        followUseVisibility(onScreen);
        noteUsed(`a`);
        onScreen.value = false;
        activeSandboxId.value = `b`;
        noteUsed(`b`);
        await nextTick();
        expect(recentSandboxes.value).toEqual([`a`]);
        onScreen.value = true;
        await nextTick();
        expect(recentSandboxes.value).toEqual([`b`, `a`]);
    });
});
