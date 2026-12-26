import "@intentic/testing/dom";
import { type NewsAgent, tellsIn } from "@intentic/sandbox-contract/models/board/news";
import { placesOf } from "@intentic/sandbox-contract/models/board/places";
import type { AgentAttention, AgentStatus } from "@intentic/sandbox-contract/schemas/agents";
import { familyChip, familyNews, standingChip } from "../../agent-status/agentStatus-chips";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import type { FleetAgent } from "../useAgents-fleet";

/* NO SOUND WITHOUT A WORD TO LOOK AT (2026-12-26): whatever the sandbox has to tell of a fleet, in whatever state its
   cards are and whosever they are, the card it is drawn on wears a word in its corner for it. */

const STATUSES: readonly AgentStatus[] = [`idle`, `ready`, `landed`, `landing`, `conflict`, `awaiting`, `error`, `interrupted`, `stopped`, `running`, `resuming`];
const FLAGS: readonly (keyof AgentAttention)[] = [`plan`, `question`, `permission`, `capability`, `credential`, `conflict`, `need`, `leftOpen`];
const ADA = `ada@example.com`;
const card = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    title: id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    answeredAt: 1_000,
    attention: NO_ATTENTION,
    startedBy: ADA,
    open: false,
    unread: true,
    unsent: false,
    ...over,
});
const EXTENSION = { id: `intentic.pipelines`, job: `pipeline-repair` };
// Whose a conversation is, beside the cards it would ride: its reader's own, a subagent's, a review's, an earlier run's.
const KINDS: Readonly<Record<string, { readonly over: Partial<FleetAgent>; readonly beside: readonly FleetAgent[] }>> = {
    own: { over: {}, beside: [] },
    subagent: { over: { startedBy: `agent:parent` }, beside: [card(`parent`, { status: `running` })] },
    supervised: { over: { startedBy: `agent:parent` }, beside: [card(`parent`)] },
    review: { over: { startedBy: `agent:parent`, fresh: { of: `parent`, kind: `review`, at: 1 } }, beside: [card(`parent`)] },
    run: { over: { extension: EXTENSION }, beside: [card(`later`, { extension: EXTENSION, updatedAt: 9_000 })] },
    nightly: { over: { startedBy: undefined, origin: { automationId: `nightly`, provider: `schedule` } }, beside: [] },
};

// The word the reader finds on the board for what `id` tells: its card's own, or the one its family's card wears for it.
const wordFor = (id: string, on: string, fleet: readonly FleetAgent[]): string | undefined => {
    const byId = new Map(fleet.map((agent) => [agent.id, agent] as const));
    const [teller, host] = [byId.get(id), byId.get(on)];
    if (teller === undefined || host === undefined) {
        return undefined;
    }
    return on === id ? standingChip(teller)?.label : (familyChip([teller]) ?? familyNews([teller]))?.label;
};

// Every state of every kind, typed into or not.
const cases = Object.entries(KINDS).flatMap(([kind, { over, beside }]) =>
    STATUSES.flatMap((status) =>
        [undefined, ...FLAGS].flatMap((flag) =>
            ([undefined, `sent`, `steered`] as const).map((typed) => {
                const attention = flag === undefined ? NO_ATTENTION : { ...NO_ATTENTION, [flag]: true };
                const fleet: (FleetAgent & Pick<NewsAgent, "typed">)[] = [{ ...card(`it`, { ...over, status, attention }), typed }, ...beside];
                return { name: [kind, status, flag, typed].join(` `), fleet, tells: tellsIn(fleet).get(`it`) };
            }),
        ),
    ),
);

it(`every piece of news a fleet has to tell is a word on the card it is drawn on`, () => {
    const telling = cases.flatMap(({ tells, ...rest }) => (tells === undefined ? [] : [{ ...rest, tells }]));
    const silent = telling.filter(({ fleet, tells }) => wordFor(`it`, tells.card, fleet) === undefined);
    expect(silent.map(({ name, fleet, tells }) => `${name} ${tells.kind} ${placesOf(fleet).get(`it`)?.why ?? ``}`)).toEqual([]);
    // It has looked at something: a rule that tells nothing would pass the line above.
    expect(telling.length).toBeGreaterThan(500);
});
