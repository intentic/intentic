import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { landsOf, waitTargets } from "./waitTargets";

const agent = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    branch: `agent/${id}`,
    updatedAt: 1,
    open: false,
    unread: false,
    unsent: false,
    attention: {
        plan: false,
        question: false,
        permission: false,
        capability: false,
        credential: false,
        conflict: false,
    },
    ...over,
});
type Booking = Partial<NonNullable<FleetAgent[`queue`]>[`items`][number]>;
const queued = (own: Partial<NonNullable<FleetAgent[`queue`]>>, ...bookings: Booking[]): Partial<FleetAgent> => ({
    status: `idle`,
    queue: {
        items: bookings.map((booking, index) => ({ id: `m${index}`, text: `next`, voice: `person`, queuedAt: 1, revision: 1, ...booking })),
        revision: 1,
        paused: `scheduled`,
        ...own,
    },
});
const ids = (agents: readonly FleetAgent[]): string[] => waitTargets(agents, `self`, false).map(({ agent: target }) => target.id);

it(`lists what still has work to land: under way, then waiting on a press, then the rest, each newest first`, () => {
    expect(
        ids([
            agent(`ready-old`, { status: `ready` }),
            agent(`running`, { updatedAt: 2 }),
            agent(`stopped`, { status: `stopped`, updatedAt: 9 }),
            agent(`conflict`, { status: `conflict`, updatedAt: 5 }),
            agent(`asking`, { status: `awaiting`, updatedAt: 3 }),
            agent(`booked`, queued({}, {})),
            agent(`landed`, { status: `landed` }),
            agent(`idle`, { status: `idle` }),
        ]),
    ).toEqual([`asking`, `running`, `conflict`, `ready-old`, `stopped`, `booked`]);
});

// Two agents waiting for each other never go; a child's work lands into its parent, which is the one to wait for.
it.each<[string, FleetAgent]>([
    [`itself`, agent(`self`)],
    [`one waiting for it`, agent(`circular`, queued({ after: `self` }, {}))],
    // Each message carries its own booking, and the queue's own field names only the soonest.
    [`one waiting for it behind a sooner time`, agent(`circular-later`, queued({ until: 9_000 }, { until: 9_000 }, { after: `self` }))],
    [`a spawned child`, agent(`child`, { startedBy: `agent:parent-id` })],
    [`another sandbox's`, agent(`elsewhere`, { sandboxId: `box-2` })],
    [`an archived one`, agent(`archived`, { archivedAt: 5 })],
    [`one the daemon has no record of`, agent(`draft`, { status: `draft` })],
])(`never lists %s`, (_name, excluded) => {
    expect(ids([excluded, agent(`kept`)])).toEqual([`kept`]);
});

it.each([
    [`itself`, { branch: `agent/a`, autoLand: true }, false],
    [`itself`, { branch: `agent/a` }, true],
    [`you`, { branch: `agent/a` }, false],
    [`you`, { branch: `agent/a`, autoLand: false }, true],
    [`workspace`, { branch: undefined }, true],
])(`says work lands by %s for %o in a sandbox that lands: %s`, (lands, card, sandboxLands) => {
    expect(landsOf(card, sandboxLands)).toBe(lands as ReturnType<typeof landsOf>);
});
