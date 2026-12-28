import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import type { NotifyLevel } from "@intentic/sandbox-contract/schemas/agent-people";
import type { Caller } from "../auth.js";
import { framedSummary } from "../fleet-scope.js";
import { childActor } from "../principal.js";
import { placedRoster, type RosterCard } from "../../conversations/registry/projection/board-places.js";
import { OWNER_REACH, type Reach } from "../actor.js";

/* WHOSE NEWS A CARD CARRIES: the registry's card holds everybody's answers, and each reader is sent their own part. */

const ADA = "ada@example.com";
const caller = (email: string, tier: Caller["tier"]): Caller => ({ email, tier });
const OWNER = caller("own@example.com", "owner");
const card = (id: string, over: Partial<RosterCard> = {}): RosterCard => ({
    id,
    status: "idle",
    attention: NO_ATTENTION,
    provider: "claude",
    harness: "native",
    updatedAt: 1_000,
    answeredAt: 1_000,
    startedBy: ADA,
    owner: { email: ADA, since: 1 },
    ...over,
});
const asking = { status: "awaiting", attention: { ...NO_ATTENTION, question: true }, told: { asks: { at: 2_000 } } } as const;
const shown = (to: Reach, id: string, ...fleet: RosterCard[]) => {
    const own = placedRoster(fleet).find((one) => one.id === id);
    const framed = own === undefined ? undefined : framedSummary(to, own);
    return { news: framed?.news?.kind, hears: framed?.hears };
};

test("an ask waits on the people of the card it is drawn on; one nobody takes part in, on whoever runs the sandbox", () => {
    const parent = card("parent", { status: "running" });
    const child = card("child", { ...asking, attention: { ...NO_ATTENTION, permission: true }, startedBy: childActor("parent"), owner: undefined });
    expect(shown(caller(ADA, "collaborator"), "child", parent, child).news).toBe("asks");
    expect(shown(OWNER, "child", parent, child).news).toBeUndefined();
    const nobodys = card("wake", { ...asking, startedBy: undefined, owner: undefined });
    expect(shown(OWNER, "wake", nobodys)).toEqual({ news: "asks", hears: { asks: true, finished: false } });
    expect(shown(caller(ADA, "collaborator"), "wake", nobodys).news).toBeUndefined();
    // The owner's own tools are nobody signed in, and hear it all.
    expect(shown(OWNER_REACH, "child", parent, child).hears).toEqual({ asks: true, finished: true });
});

// Until 2026-12-26 a chat whose only person had turned it off fell to whoever runs the sandbox, who may be that person.
test("a chat somebody turned off is nobody else's to hear, nor theirs", () => {
    const off = (email: string, level: NotifyLevel) => card("c1", { ...asking, startedBy: email, owner: { email, since: 1 }, notify: [{ email, level, at: 1 }] });
    expect(shown(caller(ADA, "collaborator"), "c1", off(ADA, "none"))).toEqual({ news: undefined, hears: { asks: false, finished: false } });
    expect(shown(OWNER, "c1", off(ADA, "none")).hears).toEqual({ asks: false, finished: false });
    expect(shown(OWNER, "c1", off(OWNER.email, "none")).hears).toEqual({ asks: false, finished: false });
    expect(shown(OWNER, "c1", off(OWNER.email, "asks"))).toEqual({ news: "asks", hears: { asks: true, finished: false } });
});

test("a card carries news only while it still stands so, and never what the reader may not read", () => {
    const told = { finished: { turn: 1_000, at: 1_500 }, asks: { at: 2_000 } };
    const ada = caller(ADA, "collaborator");
    expect(shown(ada, "c1", card("c1", { told })).news).toBe("finished");
    // Under way again, answered since, opened since, or with nothing it wanted said.
    for (const over of [{ status: "running" }, { answeredAt: 3_000 }, { seenAt: 1_200 }, { told: { finished: { ...told.finished, quiet: true } } }] as const) {
        expect(shown(ada, "c1", card("c1", { told, ...over })).news).toBeUndefined();
    }
    const sealed = card("c1", { ...asking, seal: { readers: [{ email: ADA }] } });
    expect(shown(ada, "c1", sealed).news).toBe("asks");
    expect(shown(OWNER, "c1", sealed)).toEqual({ news: undefined, hears: { asks: false, finished: false } });
    // What every reader is sent says nothing of the marks it was read from.
    const framed = framedSummary(OWNER, placedRoster([card("c1", { told })])[0] ?? card("c1"));
    expect(Object.keys(framed ?? {}).filter((key) => key === "told" || key === "askedOn")).toEqual([]);
});
