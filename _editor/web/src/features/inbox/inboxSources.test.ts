import type { InboxFinding } from "@intentic/extension-api";
import { inboxPlacesOf } from "./inboxArea";
import { inboxBadgeOf, inboxRowsOf, inboxSectionsOf, inboxSources, registerInboxSource } from "./inboxSources";

const finding = (id: string, patch: Partial<InboxFinding> = {}): InboxFinding => ({ id, facet: `forge`, title: id, move: `you`, severity: `info`, ...patch });
const words = { owed: (count: number) => `${count} owed`, working: (count: number) => `${count} working`, title: `Inbox`, all: `Everything`, home: `/inbox` };

const disposers: (() => void)[] = [];
const register = (view: string, findings: () => readonly InboxFinding[]): void => {
    const handle = registerInboxSource(view, { view, findings, open: () => undefined });
    disposers.push(() => handle.dispose());
};
const rows = () => inboxRowsOf(inboxSources());

afterEach(() => {
    for (const dispose of disposers.splice(0)) {
        dispose();
    }
});

it(`lists the reader's move first, worst and newest ahead, and counts only that move: on the tile and as its places' sum`, () => {
    register(`forge-inbox`, () => [finding(`waiting`, { move: `others` }), finding(`old`, { since: 1 }), finding(`new`, { since: 5 })]);
    register(`pipelines`, () => [finding(`broken`, { severity: `danger` }), finding(`fixing`, { move: `agent`, severity: `danger` })]);
    expect(rows().map((row) => row.finding.id)).toEqual([`broken`, `new`, `old`, `fixing`, `waiting`]);
    expect(inboxBadgeOf(rows(), words)).toEqual({ count: 3, tone: `danger`, tooltip: `3 owed`, running: `1 working` });

    const board = (view: string) => ({ owner: view, view, key: view, label: view, icon: `bolt` as const, to: `/${view}` });
    const places = inboxPlacesOf(rows(), [board(`pipelines`), board(`forge-inbox`)], { view: `pipelines`, key: `pipelines` }, words);
    const boards = places.groups.flatMap((group) => group.items);
    expect(places.home.badge).toEqual({ count: 3, tone: `danger`, tooltip: `3 owed` });
    expect(boards.map((place) => [place.label, place.badge?.count])).toEqual([[`forge-inbox`, 2], [`pipelines`, 1]]);
    expect(boards.find((place) => place.slug === places.open)?.label).toBe(`pipelines`);
});

it(`wears no count while only agents have work left, and nothing with nothing found`, () => {
    expect(inboxBadgeOf([], words)).toBeUndefined();
    register(`one`, () => [finding(`fixing`, { move: `agent`, severity: `danger` })]);
    expect(inboxBadgeOf(rows(), words)).toEqual({ running: `1 working` });
});

it(`files what a landed fix is about to clear apart, counted by nobody, and never the reader's own move`, () => {
    register(`one`, () => [
        finding(`theirs`, { move: `others` }),
        finding(`landed`, { move: `others`, clearing: true }),
        finding(`fixing`, { move: `agent` }),
        finding(`mine`, { clearing: true }),
    ]);
    expect(inboxSectionsOf(rows()).map(({ id, rows: held }) => [id, held.map((row) => row.finding.id)])).toEqual([
        [`you`, [`mine`]],
        [`agent`, [`fixing`]],
        [`clearing`, [`landed`]],
        [`others`, [`theirs`]],
    ]);
    expect(inboxBadgeOf(rows(), words)).toMatchObject({ count: 1, running: `1 working` });
});
