// Pins that the panel's build cost (rows rendered, lines tokenized) doesn't scale with result count; a
// composable test can't see this, since it's a property of how many rows the component builds.
import "@intentic/testing/dom";
import type { WorkspaceSearchGroup } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { nextTick } from "vue";
import * as actualUi from "@intentic/ui";
import { mounting } from "../../../testing/mounting";

const tokenized: string[] = [];

// The real barrel, with only tokenizeLine recording its cost instead of running it, since grammar loading is
// what a mount can't afford; every call is a scheduled tokenize, exactly what's counted.
// Snapshotted before the mock below replaces the module: a namespace is a live binding, so calling through it
// afterwards would re-enter the stand-in rather than reach the real one.
const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => {
    return {
        ...realUi,
        useHighlighter: () => ({
            ...realUi.useHighlighter(),
            tokenizeLine: async (line: string) => {
                tokenized.push(line);
                return undefined;
            },
        }),
    };
});

const { default: WorkspaceSearchResults } = await import("./WorkspaceSearchResults.vue");

// jsdom lays nothing out, so a real scroller reports clientHeight 0; stubbing one viewport of pixels is what
// makes the assertion about the component, not jsdom.
const VIEWPORT = 400;
Object.defineProperty(globalThis.HTMLElement.prototype, `clientHeight`, { configurable: true, get: () => VIEWPORT });

const groupsOf = (files: number, hitsPerFile: number): WorkspaceSearchGroup[] =>
    Array.from({ length: files }, (_unused, file) => ({
        path: `pkg/module${file}/source${file}.ts`,
        score: 1,
        hits: Array.from({ length: hitsPerFile }, (_hit, hit) => ({
            line: hit + 1,
            text: `export const value${file}_${hit} = needle(${hit});`,
            spans: [{ start: 25, end: 31 }],
            tags: [{ kind: `text` as const }],
        })),
    }));

const mountIn = mounting();
const mount = async (props: { groups: readonly WorkspaceSearchGroup[] } & Record<string, unknown>): Promise<HTMLElement> => {
    const el = mountIn(WorkspaceSearchResults, {
        total: props.groups.reduce((sum, group) => sum + group.hits.length, 0),
        files: props.groups.length,
        partial: false,
        truncated: false,
        searching: false,
        pending: false,
        loadingMore: false,
        query: `needle`,
        ...props,
    });
    await nextTick();
    await nextTick();
    return el;
};

const rows = (el: HTMLElement): number => el.querySelectorAll(`[role="option"]`).length;

test(`a result set of thousands of rows costs a screenful of them, and scrolling swaps the screenful`, async () => {
    const el = await mount({ groups: groupsOf(200, 30) });
    const scroller = el.querySelector(`[role="listbox"]`) as HTMLElement;
    expect((scroller.firstElementChild as HTMLElement).style.height).toBe(`136400px`);
    // A viewport's worth plus overscan is what gets built and coloured; neither count grows with the result set.
    expect(rows(el)).toBeLessThan(40);
    expect(tokenized.length).toBeLessThan(40);

    scroller.scrollTop = 40_000;
    scroller.dispatchEvent(new Event(`scroll`));
    await nextTick();
    expect(rows(el)).toBeLessThan(40);
    expect(el.textContent).not.toContain(`source0.ts`);
    expect(tokenized.length).toBeLessThan(80);

    // A row outside the window has no element until its place has been scrolled to.
    (scroller.querySelector(`[role="option"]`) as HTMLElement).dispatchEvent(new KeyboardEvent(`keydown`, { key: `End`, bubbles: true }));
    await nextTick();
    await nextTick();
    expect(document.activeElement?.textContent).toContain(`needle(29)`);
});

// The same scan ceiling bounds both totals: a "+" beside a bare file count would wrongly claim that one is exact.
test(`the count line says both totals are floors, and a cut page offers the rest`, async () => {
    const el = await mount({ groups: groupsOf(1, 50), total: 4_211, files: 87, partial: true, truncated: true });
    expect(el.textContent).toMatch(/4,211\+.*87\+/u);
    expect([...el.querySelectorAll(`button:not([role])`)]).toHaveLength(1);
});
