import "@intentic/testing/dom";
import {
    answered,
    type BringBackState,
    chosenPaths,
    firstChosen,
    IDLE,
    type ProjectAnswer,
    projectAnswer,
    type SandboxChange,
    sectionShown,
} from "./bringBack";

const CHANGES: SandboxChange[] = [
    { path: `notes/plan.md`, kind: `modified`, size: 120 },
    { path: `src/new.ts`, kind: `added` },
    { path: `old.txt`, kind: `deleted` },
];

const refused = (kind: `changes` | `brought-back` | `direction`, error = `Stopped.`): ProjectAnswer => ({ kind, result: { ok: false, error } });
const found = (changes: SandboxChange[]): ProjectAnswer => ({ kind: `changes`, result: { ok: true, direction: `to-sandbox`, changes } });
const checked = (changes: SandboxChange[]): BringBackState[`step`] => ({ at: `checked`, changes, truncated: false });

// The app's answer crosses a process boundary: a shape this page has no answer for is nothing, never a guess.
it.each<[string, unknown, ReturnType<typeof projectAnswer>]>([
    [
        `a change made on both sides, dropping a field it has no use for`,
        { kind: `changes`, result: { ok: true, direction: `both`, changes: [{ path: `a`, kind: `modified`, conflict: true, hash: `abc` }] } },
        { kind: `changes`, result: { ok: true, direction: `both`, changes: [{ path: `a`, kind: `modified`, conflict: true }] } },
    ],
    [
        `a restore whose skipped list cannot be read`,
        { kind: `restored`, result: { ok: true, restored: 2, skipped: [`anything`] } },
        { kind: `restored`, result: { ok: true, restored: 2 } },
    ],
    [`an unknown direction`, { kind: `changes`, result: { ok: true, direction: `sideways`, changes: [] } }, undefined],
    [`a change of no path`, { kind: `changes`, result: { ok: true, direction: `both`, changes: [{ path: ``, kind: `added` }] } }, undefined],
    [`a bring-back with no restore point`, { kind: `brought-back`, result: { ok: true, applied: [] } }, undefined],
    [`a word, not an answer`, `changes`, undefined],
])(`reads %s`, (_case, detail, expected) => {
    expect(projectAnswer(new CustomEvent(`intentic:project`, { detail }))).toEqual(expected);
});

const CHECKING: BringBackState = { ...IDLE, step: { at: `checking` } };
const RECEIPT: BringBackState = { ...IDLE, step: { at: `brought`, point: `rp-1`, count: 2, skipped: [] } };
const BRINGING: BringBackState = { ...IDLE, step: { at: `bringing`, count: 2 } };
const quiet = (state: BringBackState): BringBackState => ({ ...state, quiet: true });

/* The receipt holds the reader's Undo, so nothing but a newer change may take it away; a check the window made by itself
   is drawn only when it is news, and never over the reader's own step. */
it.each<[string, BringBackState, ProjectAnswer, BringBackState[`step`]]>([
    [`lists what a check found`, CHECKING, found(CHANGES), checked(CHANGES)],
    [`says why the reader's check failed`, CHECKING, refused(`changes`), { at: `failed`, error: `Stopped.` }],
    [`says why it never reached a sandbox`, CHECKING, { kind: `error`, verb: `changes`, error: `No agent.` }, { at: `failed`, error: `No agent.` }],
    [`says why a bring-back failed`, BRINGING, refused(`brought-back`, `Disk full.`), { at: `failed`, error: `Disk full.` }],
    [
        `keeps a bring-back's restore point`,
        BRINGING,
        { kind: `brought-back`, result: { ok: true, point: `rp-1`, applied: [{ path: `old.txt`, kind: `deleted` }] } },
        { at: `brought`, point: `rp-1`, count: 1, skipped: [] },
    ],
    [`counts what an undo restored`, RECEIPT, { kind: `restored`, result: { ok: true, restored: 2 } }, { at: `restored`, count: 2 }],
    [`keeps the receipt when a switch of direction fails`, RECEIPT, refused(`direction`), RECEIPT.step],
    [`says nothing of a failed quiet check`, quiet(RECEIPT), refused(`changes`), RECEIPT.step],
    [`keeps the receipt when a quiet check finds nothing`, quiet(RECEIPT), found([]), RECEIPT.step],
    [`gives the receipt up to changes a quiet check found`, quiet(RECEIPT), found(CHANGES), checked(CHANGES)],
    [`leaves a copy on its way alone`, quiet(BRINGING), found(CHANGES), BRINGING.step],
])(`%s`, (_case, state, answer, step) => {
    const after = answered(state, answer);
    expect(after.step).toEqual(step);
    expect(after.quiet).toBe(false);
});

it(`switches direction beside the step, and says why it could not`, () => {
    const switching = { ...IDLE, direction: `to-sandbox`, switching: true } as const;
    expect(answered(switching, { kind: `direction`, result: { ok: true, direction: `both` } })).toEqual({ ...IDLE, direction: `both` });
    const unreached: ProjectAnswer = { kind: `error`, verb: `direction`, error: `Stopped.` };
    for (const answer of [refused(`direction`), unreached]) {
        expect(answered(switching, answer)).toEqual({ ...IDLE, direction: `to-sandbox`, switchError: `Stopped.` });
    }
});

// "Bring back changes" over a folder with nothing to bring back read as a fault (2026-10-12).
it(`is drawn only with something to bring back, something under way, or a direction to switch back`, () => {
    const hidden: BringBackState[] = [IDLE, quiet(IDLE), { ...IDLE, step: checked([]) }];
    const shown: BringBackState[] = [
        { ...IDLE, step: checked(CHANGES) },
        CHECKING,
        RECEIPT,
        { ...IDLE, direction: `both` },
        { ...IDLE, switchError: `Stopped.` },
    ];
    expect(hidden.map(sectionShown)).toEqual([false, false, false]);
    expect(shown.map(sectionShown)).toEqual([true, true, true, true, true]);
});

// Always by name, even when every one is chosen: without the list the app would take whatever the sandbox holds when the
// link lands, deletions included. A change made on both sides starts out as the reader's own.
it(`names the chosen changes in the review's order, starting from all but the conflicts`, () => {
    const changes: SandboxChange[] = [...CHANGES, { path: `notes/draft.md`, kind: `modified`, conflict: true }];
    expect(chosenPaths(changes, firstChosen(changes))).toEqual([`notes/plan.md`, `src/new.ts`, `old.txt`]);
    expect(chosenPaths(changes, new Set([`old.txt`, `notes/plan.md`]))).toEqual([`notes/plan.md`, `old.txt`]);
});
