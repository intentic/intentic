import type { InboxFinding } from "@intentic/extension-api";
import { inboxPlacesOf } from "./inboxArea";
import { canWait, findingAbout, inboxRowsOf, inboxSectionsOf, inboxSources, owedBadgeOf, registerInboxSource } from "./inboxSources";

const finding = (id: string, patch: Partial<InboxFinding> = {}): InboxFinding => ({ id, facet: `forge`, title: id, move: `you`, severity: `info`, ...patch });
const owed = (count: number): string => `${count} owed`;
const words = { owed, title: `Inbox`, all: `Everything`, home: `/inbox` };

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

it(`lists the reader's move first, worst and newest ahead, and counts only what of it cannot wait, whole and by place`, () => {
    const trouble = { severity: `warning` as const };
    register(`forge-inbox`, () => [finding(`waiting`, { move: `others` }), finding(`bump`), finding(`old`, { since: 1, ...trouble }), finding(`new`, { since: 5, ...trouble })]);
    register(`pipelines`, () => [finding(`broken`, { severity: `danger` }), finding(`fixing`, { move: `agent`, severity: `danger` })]);
    expect(rows().map((row) => row.finding.id)).toEqual([`broken`, `new`, `old`, `bump`, `fixing`, `waiting`]);

    const board = (view: string) => ({ owner: view, view, key: view, label: view, icon: `bolt` as const, to: `/${view}` });
    const places = inboxPlacesOf(rows(), [board(`pipelines`), board(`forge-inbox`)], { view: `pipelines`, key: `pipelines` }, words);
    const boards = places.groups.flatMap((group) => group.items);
    expect(places.home.badge).toEqual({ count: 3, tone: `danger`, tooltip: `3 owed` });
    expect(boards.map((place) => [place.label, place.badge?.count])).toEqual([[`forge-inbox`, 2], [`pipelines`, 1]]);
    expect(boards.find((place) => place.slug === places.open)?.label).toBe(`pipelines`);
});

it(`wears no count while only agents have work left or what is left can wait, and nothing with nothing found`, () => {
    expect(owedBadgeOf([], owed)).toBeUndefined();
    register(`one`, () => [finding(`fixing`, { move: `agent`, severity: `danger` }), finding(`bump`)]);
    expect(owedBadgeOf(rows(), owed)).toBeUndefined();
});

it(`lets the reader's routine wait, but nothing worse, nor an agent that stands still until they answer`, () => {
    const agent = (stance: NonNullable<InboxFinding["agent"]>["stance"]) => ({ agent: { conversationId: stance, stance, label: stance } });
    register(`one`, () => [
        finding(`bump`),
        finding(`landed`, agent(`landed`)),
        finding(`asks`, agent(`needs-you`)),
        finding(`fixed`, agent(`ready`)),
        finding(`trouble`, { severity: `warning` }),
        finding(`theirs`, { move: `others` }),
    ]);
    expect(rows().filter(canWait).map((row) => row.finding.id)).toEqual([`bump`, `landed`]);
});

it(`says where a finding is and what is owed on one line, but leaves the step an agent left to be read whole`, () => {
    const stepped = finding(`a`, { where: `web`, ref: `#12`, owes: `Add the DNS record.`, since: 0 });
    expect(findingAbout(stepped, 60_000)).toStartWith(`web · #12 · Add the DNS record. · `);
    expect(findingAbout({ ...stepped, outcome: { step: `Add the DNS record.` }, since: undefined }, 60_000, `Gave it back`)).toBe(`web · #12 · Gave it back`);
});

it(`files what a landed fix is about to clear apart, counted by nobody, and never the reader's own move`, () => {
    register(`one`, () => [
        finding(`theirs`, { move: `others` }),
        finding(`landed`, { move: `others`, clearing: true }),
        finding(`fixing`, { move: `agent` }),
        finding(`mine`, { clearing: true, severity: `warning` }),
        finding(`bump`),
    ]);
    expect(inboxSectionsOf(rows()).map(({ id, rows: held }) => [id, held.map((row) => row.finding.id)])).toEqual([
        [`you`, [`mine`]],
        [`wait`, [`bump`]],
        [`agent`, [`fixing`]],
        [`clearing`, [`landed`]],
        [`others`, [`theirs`]],
    ]);
    expect(owedBadgeOf(rows(), owed)).toMatchObject({ count: 1 });
});
