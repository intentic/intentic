// The order Next Chat That Needs You walks: what waits on the reader first, then news not read yet, oldest first (tabs.ts).
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { needsYouQueue } from "../tabs";

const ME = { email: `ada@example.com`, operates: true };

const card = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    title: `agent ${id}`,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    startedBy: ME.email,
    open: false,
    unread: false,
    unsent: false,
    ...over,
});
const asking = (id: string, updatedAt: number): FleetAgent => card(id, { status: `awaiting`, updatedAt });
const news = (id: string, updatedAt: number): FleetAgent => card(id, { unread: true, updatedAt });
const ids = (agents: readonly FleetAgent[]): string[] => agents.map((agent) => agent.id);

test(`walks what waits on the reader, newest first, then unread news, oldest first`, () => {
    const fleet = [news(`late-news`, 900), asking(`old-question`, 100), news(`early-news`, 300), asking(`new-question`, 500), card(`read`)];
    expect(ids(needsYouQueue(fleet, ME))).toEqual([`new-question`, `old-question`, `early-news`, `late-news`]);
});

test(`leaves out what is still working, a workflow step, and another sandbox's agent`, () => {
    const fleet = [
        card(`working`, { status: `running`, unread: true }),
        // SAFETY: needsYouQueue reads only whether a step belongs to a run, never the run's facts.
        card(`step`, { unread: true, workflow: { runId: `r1` } as FleetAgent["workflow"] }),
        card(`elsewhere`, { unread: true, sandboxId: `other` }),
        news(`mine`, 200),
    ];
    expect(ids(needsYouQueue(fleet, ME))).toEqual([`mine`]);
});

// The badge counts none of these and the chime rings for none, yet the walk went through every one, oldest first.
test(`leaves out what reported to somebody else: a subagent, a run, a colleague's chat`, () => {
    const fleet = [
        news(`parent`, 900),
        card(`subagent`, { unread: true, startedBy: `agent:parent` }),
        // Its land goes into the parent's checkout, which settles it.
        card(`clashing`, { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true }, startedBy: `agent:parent` }),
        card(`repair`, { unread: true, extension: { id: `intentic.pipelines`, job: `pipeline-repair` } }),
        card(`nightly`, { unread: true, startedBy: undefined, origin: { automationId: `nightly`, provider: `schedule` } }),
        card(`bobs`, { status: `awaiting`, startedBy: `bob@example.com`, owner: { email: `bob@example.com`, since: 1 } }),
        // One of the reader's own on the subagent's work is theirs to read.
        news(`review`, 800),
    ].map((agent) => (agent.id === `review` ? { ...agent, startedBy: `agent:subagent`, owner: { email: ME.email, since: 1 }, fresh: { of: `subagent`, kind: `review` as const, at: 1 } } : agent));
    expect(ids(needsYouQueue(fleet, ME))).toEqual([`review`, `parent`]);
});
