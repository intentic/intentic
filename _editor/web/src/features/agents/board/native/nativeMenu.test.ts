import "@intentic/testing/dom";
import { t } from "@intentic/ui/i18n";
import type { AgentMenuFacts } from "../../../../models/fleet/presses/agentMenu";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../testing/fleetAgent";
import { uncarded } from "../useAgentFilter";
import { earlierCard } from "./nativeEarlier";
import { type NativeMenuHost, nativeMenuRows } from "./nativeMenu";

// The part of an agent's one menu the Android app asks this page for: by the menu's own rules, and never a row the app draws.

const host = (over: Partial<NativeMenuHost> = {}) => ({ tellWhenDone: jest.fn(), claim: jest.fn(), page: (act: string) => `/agents/a1?act=${act}`, asks: true, ...over });
const facts = (over: Partial<AgentMenuFacts> = {}): AgentMenuFacts => ({ here: true, canShip: true, may: () => true, me: `ada@acme.dev`, shared: true, ...over });
const card = (over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(`a1`, { branch: `agent/a1`, ...over });
const ids = (over: Partial<FleetAgent>, given: Partial<AgentMenuFacts> = {}, on = host()): string[] => nativeMenuRows(card(over), facts(given), on).map(({ id }) => id);

it(`tells the rows the app has none of, each with where it is finished`, () => {
    const done = { status: `landed`, diff: { files: 2, insertions: 4, deletions: 1 } } as const;
    expect(ids(done)).toEqual([`share`, `followUp`, `startFresh:review`, `startFresh:test`, `startFresh:ask`, `claim`, `settings`]);
    const rows = nativeMenuRows(card(done), facts(), host());
    expect(rows.find(({ id }) => id === `startFresh:review`)).toMatchObject({ label: t(`agents.freshSession.kind.review`), fresh: { kind: `review` } });
    expect(rows.find(({ id }) => id === `startFresh:ask`)).toMatchObject({ ask: ``, fresh: { kind: `ask` } });
    expect(rows.find(({ id }) => id === `followUp`)?.ask).toContain(`a1`);
    expect(rows.every(({ mark }) => mark?.glyph !== undefined)).toBe(true);
});

it(`leaves Undo to the page, which asks what goes first`, () => {
    const rows = nativeMenuRows(card({ status: `landed`, undoable: true }), facts(), host());
    expect(rows.find(({ id }) => id === `undo`)).toMatchObject({ label: t(`agents.undoLanded.menu`), path: `/agents/a1?act=undo` });
});

it(`leaves out what the reader may not press, and words for a new agent where the app takes none`, () => {
    expect(ids({ status: `landed` }, { may: () => false, canShip: false })).toEqual([`share`]);
    expect(ids({ status: `landed` }, {}, host({ asks: false }))).not.toContain(`followUp`);
});

it(`books a check of work still being made for its turn's end, by the web's own words for it`, () => {
    const rows = nativeMenuRows(card({ status: `running`, actsAs: `shop` }), facts(), host());
    expect(rows.find(({ id }) => id === `startFresh:test`)).toMatchObject({
        label: t(`agents.freshSession.kindAfterTurn.test`),
        ask: t(`agents.freshSession.testInWords`),
        fresh: { kind: `test`, afterTurn: true, actsAs: `shop` },
    });
});

it(`tells of a land only where the card's own word does not, for work its next turn lands by itself`, () => {
    expect(ids({ status: `ready` })).not.toContain(`land`);
    const rows = nativeMenuRows(card({ status: `idle`, landsWithNextTurn: true }), facts(), host());
    expect(rows.find(({ id }) => id === `land`)).toMatchObject({ hint: t(`agents.words.landsWithNextTurn`) });
});

it(`does what needs no page itself, and takes back what is on`, () => {
    const going = host();
    const rows = nativeMenuRows(card({ status: `running` }), facts(), going);
    const tell = rows.find(({ id }) => id === `tellWhenDone`);
    expect(tell).toMatchObject({ done: t(`agents.agentSessionMenu.tellWhenDoneSet`) });
    tell?.run?.();
    rows.find(({ id }) => id === `claim`)?.run?.();
    expect(going.tellWhenDone).toHaveBeenCalledWith(true);
    expect(going.claim).toHaveBeenCalledTimes(1);
});

it(`draws the earlier chats no agent carries as one card, a line each, and none for none`, () => {
    expect(uncarded([{ id: `s1`, title: `Checkout`, updatedAt: 1 }, { id: `s2`, title: `Cart`, updatedAt: 1 }], [{ sessionId: `s1` }]).map(({ id }) => id)).toEqual([`s2`]);
    const now = Date.UTC(2026, 11, 31);
    expect(earlierCard([], now, (id) => id)).toBeUndefined();
    const found = earlierCard([{ id: `s1`, title: `Checkout`, updatedAt: now - 3_600_000, snippet: { text: `the checkout total` } as never }, { id: `s2`, title: `Cart`, updatedAt: now }], now, (id) => `/agents/${id}`);
    expect(found?.title).toBe(t(`agents.boardLanes.inEarlierChats`, { count: 2 }));
    expect(found?.rows?.map(({ title, note, path }) => [title, note, path])).toEqual([[`Checkout`, `the checkout total`, `/agents/s1`], [`Cart`, undefined, `/agents/s2`]]);
});
