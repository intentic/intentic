import type { InboxFinding, InboxSource } from "@intentic/extension-api";
import { type InboxBoard, inboxPlacesOf, inInbox } from "./inboxArea";
import { inboxRowsOf, inboxSources, registerInboxSource } from "./inboxSources";

const finding = (id: string, patch: Partial<InboxFinding> = {}): InboxFinding => ({ id, facet: `forge`, title: id, move: `you`, severity: `info`, ...patch });
const sourceOf = (view: string, findings: readonly InboxFinding[]): InboxSource => ({ view, findings: () => findings, open: () => undefined });
const board = (view: string, label: string): InboxBoard => ({ owner: view, view, key: view, label, icon: `bolt`, to: `/s/x/ext/${view}` });

const words = {
    title: `Inbox`,
    all: `Everything`,
    home: `/s/x/ext/inbox`,
    owed: (count: number) => `${count} owed`,
    working: (count: number) => `${count} working`,
};

const disposers: (() => void)[] = [];
const register = (owner: string, source: InboxSource): void => {
    const handle = registerInboxSource(owner, source);
    disposers.push(() => handle.dispose());
};

afterEach(() => {
    for (const dispose of disposers.splice(0)) {
        dispose();
    }
});

it(`counts Everything as the sum of its places, each board by its own source's rule, and no agent at work`, () => {
    register(`pipelines`, sourceOf(`pipelines`, [finding(`main`, { facet: `ci`, severity: `danger` }), finding(`fixing`, { facet: `ci`, move: `agent` })]));
    register(`forge-inbox`, sourceOf(`forge-inbox`, [finding(`pr`), finding(`waiting`, { move: `others` })]));
    const places = inboxPlacesOf(inboxRowsOf(inboxSources()), [board(`pipelines`, `Pipelines`), board(`forge-inbox`, `Issues & PRs`)], { view: `inbox`, key: `inbox` }, words);
    expect(places.home).toMatchObject({ label: `Everything`, to: `/s/x/ext/inbox`, badge: { count: 2, tone: `danger`, tooltip: `2 owed` } });
    expect(places.home.badge).not.toHaveProperty(`running`);
    expect(places.groups.flatMap((group) => group.items).map((place) => [place.label, place.badge?.count])).toEqual([
        [`Issues & PRs`, 1],
        [`Pipelines`, 1],
    ]);
    expect(places.open).toBe(`inbox`);
});

it(`keeps the boards in one order whatever they hold, an unknown one after the known by name`, () => {
    const places = inboxPlacesOf(
        [],
        [board(`zeta`, `Zeta`), board(`product-health`, `Product health`), board(`alpha`, `Alpha`), board(`issues`, `Issues`), board(`pipelines`, `Pipelines`)],
        { view: `inbox`, key: `inbox` },
        words,
    );
    expect(places.groups.flatMap((group) => group.items).map((place) => place.label)).toEqual([`Issues`, `Pipelines`, `Product health`, `Alpha`, `Zeta`]);
    expect(places.home.badge).toBeUndefined();
});

it(`picks the board on screen, and Everything on the Inbox's own page`, () => {
    const boards = [board(`pipelines`, `Pipelines`), board(`forge-inbox`, `Issues & PRs`)];
    const onBoard = inboxPlacesOf([], boards, { view: `pipelines`, key: `pipelines` }, words);
    expect(onBoard.groups[0]?.items.find((place) => place.slug === onBoard.open)?.label).toBe(`Pipelines`);
    expect(inboxPlacesOf([], [], { view: `inbox`, key: `inbox` }, words).groups).toEqual([]);
});

it(`takes a source's board into the Inbox only while the source is registered`, () => {
    expect(inInbox(`inbox`)).toBe(true);
    expect(inInbox(`pipelines`)).toBe(false);
    register(`pipelines`, sourceOf(`pipelines`, []));
    expect(inInbox(`pipelines`)).toBe(true);
    expect(inInbox(`workflows`)).toBe(false);
});
