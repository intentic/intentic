import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { desktopLinks } from "../../testing/desktopPages";
import { BRING_BACK_CAP, type SandboxChange } from "./bringBack";
import { activeSandboxId } from "../../app/storage/activeSandbox";

const handed = desktopLinks();

const CHANGES: SandboxChange[] = [
    { path: `api/server.ts`, kind: `modified` },
    { path: `old.txt`, kind: `deleted` },
];

const pathsOf = (changes: readonly SandboxChange[]): Set<string> => new Set(changes.map((change) => change.path));
const paramOf = (link: string | undefined, name: string): string | null => new URL(link ?? `intentic://none`).searchParams.get(name);

// Past the time a folder settles on screen before its first check.
const SETTLED_MS = 2_000;

const answer = (detail: unknown): void => {
    window.dispatchEvent(new CustomEvent(`intentic:project`, { detail }));
};
const checkFound = (changes: SandboxChange[]): void => answer({ kind: `changes`, result: { ok: true, direction: `to-sandbox`, changes } });

// The exchange is the window's, so each case has a window of its own; a page on screen is a scope inside it.
let pages = effectScope();
const windowOf = async () => {
    const { useBringBack, useQuietChecks } = await freshImport<typeof import("./useBringBack")>("./useBringBack", import.meta.url);
    return {
        section: () => pages.run(useBringBack)!,
        checksQuietly: (ready: () => boolean) => pages.run(() => useQuietChecks(ready)),
    };
};

beforeEach(() => {
    pages = effectScope();
    activeSandboxId.value = `folder-a`;
});

afterEach(() => {
    pages.stop();
    activeSandboxId.value = undefined;
});

it(`names every change the review showed, never left for the app to read as everything`, async () => {
    const { bringBack, state } = (await windowOf()).section();
    bringBack(CHANGES, pathsOf(CHANGES));
    const links = handed();
    expect(links).toHaveLength(1);
    expect(paramOf(links[0], `paths`)).toBe(JSON.stringify([`api/server.ts`, `old.txt`]));
    expect(state.value.step).toEqual({ at: `bringing`, count: 2 });
});

it(`sends nothing for nothing chosen, or for more than one link names`, async () => {
    const { bringBack, state } = (await windowOf()).section();
    const many: SandboxChange[] = Array.from({ length: BRING_BACK_CAP + 1 }, (_, index) => ({ path: `gen/${index}.txt`, kind: `added` }));
    bringBack(CHANGES, new Set());
    bringBack(many, pathsOf(many));
    expect([handed(), state.value.step]).toEqual([[], { at: `idle` }]);
    bringBack(many, pathsOf(many.slice(1)));
    expect(handed()).toHaveLength(1);
});

it(`checks a folder once it has settled, and not again within the minute, nor one that is not ready`, async () => {
    const page = await windowOf();
    let ready = false;
    page.checksQuietly(() => ready);
    jest.advanceTimersByTime(SETTLED_MS);
    window.dispatchEvent(new Event(`focus`));
    expect(handed()).toEqual([]);

    ready = true;
    window.dispatchEvent(new Event(`focus`));
    window.dispatchEvent(new Event(`focus`));
    expect(handed().map((link) => paramOf(link, `do`))).toEqual([`changes`]);
});

it(`keeps an answer that lands while the section is off screen, Undo's restore point with it`, async () => {
    const page = await windowOf();
    page.section().bringBack(CHANGES, pathsOf(CHANGES));
    handed();
    pages.stop();
    answer({ kind: `brought-back`, result: { ok: true, point: `p-1`, applied: [{ path: `api/server.ts`, kind: `modified` }] } });
    pages = effectScope();
    const again = page.section();
    expect(again.state.value.step).toEqual({ at: `brought`, point: `p-1`, count: 1, skipped: [] });
    again.undo();
    expect(paramOf(handed()[0], `point`)).toBe(`p-1`);
});

// Two checks out at once: the window's own on the folder it left, and the reader's on the one it arrived at.
it(`gives answers to the folders that asked, in the order they asked, wherever the window is by then`, async () => {
    const page = await windowOf();
    page.checksQuietly(() => true);
    jest.advanceTimersByTime(SETTLED_MS);
    activeSandboxId.value = `folder-b`;
    const { check, state } = page.section();
    check();
    checkFound(CHANGES);
    expect(state.value.step).toEqual({ at: `checking` });
    checkFound([]);
    expect(state.value.step).toEqual({ at: `checked`, changes: [], truncated: false });
    activeSandboxId.value = `folder-a`;
    expect(state.value.step).toEqual({ at: `checked`, changes: CHANGES, truncated: false });
});

it(`gives up on a check the app never answers, so the next answer is not read as its`, async () => {
    const page = await windowOf();
    page.checksQuietly(() => true);
    jest.advanceTimersByTime(SETTLED_MS + 120_000);
    activeSandboxId.value = `folder-b`;
    const { check, state } = page.section();
    check();
    checkFound(CHANGES);
    expect(state.value.step.at).toBe(`checked`);
});
