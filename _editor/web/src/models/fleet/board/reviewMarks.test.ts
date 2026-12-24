import "@intentic/testing/dom";
import { reviewMarksKey, storeJson } from "../../../app/storage/browserStorage";
import type { AgentChange, GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { ref, watch } from "vue";
import { changedAmong, reviewFileVersion, reviewPassOf, viewedAmong, viewedByAgent } from "./reviewMarks";

// A mark stands for the version of a file's diff it was given to: a refresh that reads the same file again keeps it, an
// edit to that file ends it and says so, and nothing about one file moves another's.
type Change = Pick<GitChange, "path" | "status" | "from" | "additions" | "deletions" | "code"> & Partial<Pick<AgentChange, "revision" | "landed">>;
const rowOf = (change: Change) => ({ key: JSON.stringify([`root`, change.path]), version: reviewFileVersion(change) });
const A: Change = { path: `src/a.ts`, status: `modified`, additions: 12, deletions: 3 };
const B: Change = { path: `src/b.ts`, status: `added`, additions: 40, deletions: 0 };
const [a, b] = [rowOf(A), rowOf(B)];
const edited = rowOf({ ...A, additions: 15 });

afterEach(() => {
    localStorage.clear();
    viewedByAgent.value = new Map();
});

it(`moves a file's version with its diff, and with nothing else on the row`, () => {
    const moves = (from: Change, over: Partial<Change>) => reviewFileVersion({ ...from, ...over }) !== reviewFileVersion(from);
    const revised = { ...A, revision: `3f1c` };
    // The daemon's revision covers a reword that keeps both counts.
    expect([moves(revised, { revision: `9d04` }), moves(revised, { status: `renamed`, from: `src/old.ts` }), moves(revised, { additions: 13 })]).toEqual([true, true, false]);
    // compat(daemon<1.438.0): a row without `revision` is versioned by its counts, a binary file's absent ones apart from zero.
    expect([moves(A, { additions: 13 }), moves(A, { deletions: 4 }), moves(A, { status: `deleted` }), moves({ path: `x.png`, status: `modified` }, { additions: 0, deletions: 0 })]).toEqual([true, true, true, true]);
    expect([moves(A, { landed: true }), moves(revised, { landed: true, code: { additions: 9, deletions: 1 } })]).toEqual([false, false]);
});

it(`ends a mark when that file's diff changes, says so, and gives it back when the diff returns`, () => {
    const files = ref([a, b]);
    const pass = reviewPassOf(ref(`agent-1`));
    const reads = () => ({ viewed: [...viewedAmong(pass.marks.value, files.value)], changed: [...changedAmong(pass.marks.value, files.value)] });
    pass.setViewed([a, b], true);
    files.value = [rowOf({ ...A }), rowOf({ ...B })];
    expect(reads()).toEqual({ viewed: [a.key, b.key], changed: [] });
    files.value = [edited, b];
    expect(reads()).toEqual({ viewed: [b.key], changed: [a.key] });
    files.value = [a, b];
    expect(reads()).toEqual({ viewed: [a.key, b.key], changed: [] });
    files.value = [edited, b];
    // A whole heading in one write, over whichever versions its rows show.
    let writes = 0;
    const stop = watch(viewedByAgent, () => writes++, { flush: `sync` });
    pass.setViewed(files.value, true);
    stop();
    expect(writes).toBe(1);
    expect(reads()).toEqual({ viewed: [a.key, b.key], changed: [] });
    pass.setViewed(files.value, false);
    expect(pass.marks.value.size).toBe(0);
});

it(`keeps marks through a reload, to one agent and one sandbox, and follows a second window's edits`, () => {
    const [agent, at] = [ref(`agent-1`), ref(`alpha`)];
    reviewPassOf(agent, at).setViewed([a, b], true);
    viewedByAgent.value = new Map();
    const back = reviewPassOf(agent, at);
    const viewed = () => [...viewedAmong(back.marks.value, [a, b])];
    expect(viewed()).toEqual([a.key, b.key]);
    at.value = `beta`;
    expect(viewed()).toEqual([]);
    [at.value, agent.value] = [`alpha`, `agent-2`];
    expect(viewed()).toEqual([]);
    agent.value = `agent-1`;
    const key = reviewMarksKey(JSON.stringify([`alpha`, `agent-1`]));
    storeJson(key, [[a.key, a.version]]);
    window.dispatchEvent(new StorageEvent(`storage`, { key }));
    expect(viewed()).toEqual([a.key]);
});
