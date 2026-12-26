import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { NO_ATTENTION } from "../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { agentNews, freshNews, wakeNews } from "./fleetNews";

const NEWS = { id: `finished-5`, kind: `finished`, at: 5_000 } as const;
const agent = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    open: false,
    unread: true,
    unsent: false,
    hears: { asks: true, finished: true },
    ...over,
});

it(`lists the news on the cards, less an ending opened here a moment ago, and an older sandbox's as worked out here`, () => {
    const older = new Map([[`old`, { ...NEWS, id: `finished-1` }]]);
    const listed = agentNews(`box`, [agent(`told`, { news: NEWS }), agent(`quiet`), agent(`read`, { news: NEWS, unread: false }), agent(`old`, { hears: undefined })], older);
    expect(listed.map((item) => item.id)).toEqual([`box/agent/told/finished-5`, `box/agent/old/finished-1`]);
});

// The badge counted a held automation for whoever runs the sandbox alone, and the sound rang for everybody (2026-12-26).
it(`lists an automation waiting for a yes to whoever runs the sandbox, and to nobody else`, () => {
    const held = [{ id: `w1`, automationId: `nightly`, createdAt: 7_000 } satisfies AutomationApproval];
    expect(wakeNews(`box`, held, { email: `own@example.com`, operates: true })).toMatchObject([{ id: `box/wake/w1/held`, kind: `asks`, at: 7_000 }]);
    expect(wakeNews(`box`, held, { email: undefined, operates: false })).toHaveLength(1);
    expect(wakeNews(`box`, held, { email: `bob@example.com`, operates: false })).toEqual([]);
});

it(`tells what came about after the reader left, once each`, () => {
    const items = agentNews(`box`, [agent(`before`, { news: { ...NEWS, at: 1_000 } }), agent(`after`, { news: { ...NEWS, at: 60_000 } })], new Map());
    expect(freshNews(items, new Set(), 50_000).map((item) => item.about)).toEqual([`after`]);
    expect(freshNews(items, new Set([`box/agent/after/finished-5`]), 50_000)).toEqual([]);
});
