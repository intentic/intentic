import "@intentic/testing/dom";
import { reviewMarksKey, storeJson } from "../../../app/storage/browserStorage";
import type { AgentChange, GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { ref, watch } from "vue";
import { reviewFileVersion, reviewPassOf, setAgentViewed, viewedByAgent } from "./reviewMarks";

// A mark stands for the version of a file's diff it was given to: a refresh that reads the same file again keeps it, an
// edit to that file ends it and says so, and nothing about one file moves another's.

type Change = Pick<GitChange, "path" | "status" | "from" | "additions" | "deletions"> & Pick<AgentChange, "revision">;
const rowOf = (change: Change) => ({ key: JSON.stringify([`root`, change.path]), version: reviewFileVersion(change) });
const A: Change = { path: `src/a.ts`, status: `modified`, additions: 12, deletions: 3 };
const B: Change = { path: `src/b.ts`, status: `added`, additions: 40, deletions: 0 };
const C: Change = { path: `src/c.ts`, status: `modified`, additions: 2, deletions: 2 };

afterEach(() => {
    localStorage.clear();
    viewedByAgent.value = new Map();
});

describe(`reviewFileVersion`, () => {
    it(`moves with the daemon's revision, a reword that keeps both counts included, and with nothing else on the row`, () => {
        const marked = { ...A, revision: `3f1c9a0e5b7d2c48` };
        const version = reviewFileVersion(marked);
        expect(reviewFileVersion({ ...marked })).toBe(version);
        expect(reviewFileVersion({ ...marked, revision: `9d04b2e17a6c5f31` })).not.toBe(version);
        expect(reviewFileVersion({ ...marked, status: `renamed`, from: `src/old.ts` })).not.toBe(version);
        // The counts are the daemon's to fold in: one moving alone, as a code-only count or a land does, moves nothing.
        expect(reviewFileVersion({ ...marked, additions: 13 })).toBe(version);
        const landed: AgentChange = { ...marked, landed: true, code: { additions: 9, deletions: 1 } };
        expect(reviewFileVersion(landed)).toBe(version);
    });

    // compat(daemon<1.438.0): a row without `revision` is versioned by its counts.
    it(`moves with the file's counts, status or rename source when the daemon sends no revision`, () => {
        const version = reviewFileVersion(A);
        expect(reviewFileVersion({ ...A })).toBe(version);
        expect(reviewFileVersion({ ...A, additions: 13 })).not.toBe(version);
        expect(reviewFileVersion({ ...A, deletions: 4 })).not.toBe(version);
        expect(reviewFileVersion({ ...A, status: `deleted` })).not.toBe(version);
        expect(reviewFileVersion({ ...A, status: `renamed`, from: `src/old.ts` })).not.toBe(reviewFileVersion({ ...A, status: `renamed`, from: `src/older.ts` }));
        // A land, or a code-only count arriving or going, leaves the diff as it was.
        const landed: GitChange & { landed: boolean } = { ...A, landed: true };
        const counted: GitChange = { ...A, code: { additions: 9, deletions: 1 } };
        expect(reviewFileVersion(landed)).toBe(version);
        expect(reviewFileVersion(counted)).toBe(version);
    });

    it(`tells a binary file's absent counts apart from zero`, () => {
        expect(reviewFileVersion({ status: `modified` })).toBe(`["modified",null,null,null]`);
        expect(reviewFileVersion({ status: `modified`, additions: 0, deletions: 0 })).toBe(`["modified",null,0,0]`);
    });
});

describe(`reviewPassOf`, () => {
    it(`keeps a mark through navigation and refreshes, and ends it, said as changed, when that file's diff changes`, () => {
        const files = ref([rowOf(A), rowOf(B), rowOf(C)]);
        const pass = reviewPassOf(ref(`agent-1`), files);
        pass.setViewed([rowOf(A), rowOf(B)], true);
        expect([...pass.viewed.value]).toEqual([rowOf(A).key, rowOf(B).key]);
        expect(pass.viewedCount.value).toBe(2);

        // Leaving the review and coming back, then a refresh that reads every file the same.
        const back = reviewPassOf(ref(`agent-1`), files);
        files.value = [rowOf({ ...A }), rowOf({ ...B }), rowOf({ ...C })];
        expect([...back.viewed.value]).toEqual([rowOf(A).key, rowOf(B).key]);
        expect([...back.changed.value]).toEqual([]);

        // The agent edits a.ts again: its tick goes, the row says it changed, b.ts keeps its own, c.ts was never marked.
        files.value = [rowOf({ ...A, additions: 15 }), rowOf(B), rowOf(C)];
        expect([...back.viewed.value]).toEqual([rowOf(B).key]);
        expect([...back.changed.value]).toEqual([rowOf(A).key]);
        expect(back.viewedCount.value).toBe(1);

        // Marking it again marks the version on screen.
        back.setViewed([rowOf({ ...A, additions: 15 })], true);
        expect([...back.viewed.value]).toEqual([rowOf(A).key, rowOf(B).key]);
        expect([...back.changed.value]).toEqual([]);
    });

    it(`ticks and unticks a whole heading in one write, over whichever versions its rows show`, () => {
        const files = ref([rowOf(A), rowOf(B), rowOf(C)]);
        const pass = reviewPassOf(ref(`agent-2`), files);
        pass.setViewed([rowOf(A)], true);
        files.value = [rowOf({ ...A, deletions: 5 }), rowOf(B), rowOf(C)];
        expect(pass.viewedCount.value).toBe(0);

        let writes = 0;
        const stop = watch(viewedByAgent, () => writes++, { flush: `sync` });
        pass.setViewed(files.value, true);
        stop();
        expect(writes).toBe(1);
        expect([...pass.viewed.value]).toEqual(files.value.map((file) => file.key));
        expect([...pass.changed.value]).toEqual([]);

        pass.setViewed(files.value, false);
        expect([...pass.viewed.value]).toEqual([]);
        expect([...pass.changed.value]).toEqual([]);
        expect(pass.marks.value.size).toBe(0);
    });

    it(`gives the tick back when the file's diff returns to the version that was marked`, () => {
        const files = ref([rowOf(A)]);
        const pass = reviewPassOf(ref(`agent-3`), files);
        pass.setViewed(files.value, true);
        files.value = [rowOf({ ...A, additions: 20 })];
        expect([...pass.changed.value]).toEqual([rowOf(A).key]);
        files.value = [rowOf(A)];
        expect([...pass.viewed.value]).toEqual([rowOf(A).key]);
        expect([...pass.changed.value]).toEqual([]);
    });

    it(`keeps one agent's marks off another's rows at the same paths`, () => {
        const files = ref([rowOf(A)]);
        setAgentViewed(`agent-4`, files.value, true);
        expect([...reviewPassOf(ref(`agent-5`), files).viewed.value]).toEqual([]);
        expect([...reviewPassOf(ref(`agent-4`), files).viewed.value]).toEqual([rowOf(A).key]);
    });
});

it(`restores the same sandbox and revision after reload and follows a second window's edits`, () => {
    const files = ref([rowOf({ ...A, revision: `1` }), rowOf(B)]);
    const at = ref(`alpha`);
    const pass = reviewPassOf(ref(`same-id`), files, at);
    pass.setViewed(files.value, true);
    viewedByAgent.value = new Map();
    const back = reviewPassOf(ref(`same-id`), files, at);
    expect(back.viewedCount.value).toBe(2);
    at.value = `beta`;
    expect(back.viewedCount.value).toBe(0);
    at.value = `alpha`;
    files.value = [rowOf({ ...A, revision: `2` }), rowOf(B)];
    expect([...back.changed.value]).toEqual([rowOf(A).key]);
    const key = reviewMarksKey(JSON.stringify([`alpha`, `same-id`]));
    storeJson(key, [[rowOf(A).key, files.value[0]!.version]]);
    window.dispatchEvent(new StorageEvent(`storage`, { key }));
    expect([...back.viewed.value]).toEqual([rowOf(A).key]);
    expect(back.changed.value.size).toBe(0);
});
