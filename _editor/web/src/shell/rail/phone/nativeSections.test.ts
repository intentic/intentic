import type { InboxFinding, InboxSource } from "@intentic/extension-api";
import { ICONS } from "@intentic/ui/icons";
import { registerAskSource } from "../../../features/asks/askSources";
import type { InboxRow } from "../../../features/inbox/inboxSources";
import { besideBadge, nativeSection } from "./nativeSections";

// What the Android app's More is told of a place a view adds. The app keeps no copy of the web's icons and none of its
// words, so both go with it; the sandbox is the app's own to add, as on every page it opens.

const inbox = { id: `inbox`, to: `/s/box/ext/inbox`, label: `Inbox`, icon: `inbox` } as const;

it(`names a place by its page below the frame and draws its icon`, () => {
    expect(nativeSection(inbox)).toEqual({ path: `/ext/inbox`, label: `Inbox`, glyph: ICONS.inbox });
});

it(`gives a place the icon the rail gives it, over the one its view names`, () => {
    expect(nativeSection({ ...inbox, id: `automations`, icon: `check-square` }).glyph).toBe(ICONS.automations);
});

it(`says how much waits, how bad it is and what it is of`, () => {
    expect(nativeSection(inbox, { count: 3, tone: `danger`, tooltip: `3 to answer`, running: `1 working` })).toMatchObject({
        count: 3,
        tone: `danger`,
        says: `3 to answer · 1 working`,
    });
});

it(`says nothing of a place where nothing waits, and no tone that is only the resting one`, () => {
    expect(nativeSection(inbox, { count: 0, tone: `info` })).toEqual(nativeSection(inbox));
});

it(`counts at its own page what the web's board holds beside its agents, which the app's board does not draw`, () => {
    const source: InboxSource = { view: `forge-inbox`, findings: () => [], open: () => undefined };
    const row = (id: string, over: Partial<InboxFinding> = {}): InboxRow => ({ key: id, owner: `forge`, source, finding: { id, facet: `forge`, title: id, move: `you`, severity: `warning`, ...over } });
    const held = registerAskSource(`posts`, { view: `approvals`, asks: () => [{ id: `a`, facet: `actions`, kind: `Post`, title: `A`, broken: true }], open: () => undefined });
    try {
        expect(besideBadge({ owner: `core`, extension: { id: `inbox` } }, [row(`one`), row(`two`)])).toMatchObject({ count: 2, tone: `warning` });
        expect(besideBadge({ owner: `posts`, extension: { id: `approvals` } }, [row(`one`)])).toMatchObject({ count: 1, tone: `danger` });
        expect(besideBadge({ owner: `other`, extension: { id: `approvals` } }, [row(`one`)])).toBeUndefined();
    } finally {
        held.dispose();
    }
});
