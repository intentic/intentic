import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { NO_ATTENTION } from "../../models/agent-status/agentStatus-lanes";
import { newsBeforeDesk, STANDS_MS } from "./newsBeforeDesk";

const ME = { email: `ada@example.com`, operates: true };
const agent = (over: Partial<FleetAgent> = {}): FleetAgent => ({
    id: `a`,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    answeredAt: 1_000,
    attention: NO_ATTENTION,
    startedBy: ME.email,
    open: false,
    unread: true,
    unsent: false,
    ...over,
});
const working = agent({ status: `running` });
const asking = agent({ attention: { ...NO_ATTENTION, leftOpen: true } });
// The reading each of these fleets comes to, a second apart from the hour, and one more `after` the last.
const HOUR = 3_600_000;
const read = (fleets: readonly (readonly FleetAgent[])[], after: number) => {
    const before = newsBeforeDesk();
    fleets.forEach((fleet, at) => before(fleet, ME, HOUR + at * 1_000));
    const last = HOUR + (fleets.length - 1) * 1_000;
    const { news, next } = before(fleets.at(-1) ?? [], ME, last + after);
    return { news: news.get(`a`), next: next === undefined ? undefined : next - last };
};

it(`tells an ending or an ask once it has stood, and dates what was there before it as old`, () => {
    expect(read([[working], [agent()]], 1_000)).toEqual({ news: undefined, next: STANDS_MS.finished });
    expect(read([[working], [agent()]], STANDS_MS.finished).news).toEqual({ id: `finished-1000`, kind: `finished`, at: HOUR + 1_000 });
    expect(read([[working], [asking]], STANDS_MS.asks).news?.kind).toBe(`asks`);
    expect(read([[agent()]], 0).news?.at).toBe(0);
});

it(`starts over for a turn that came between, and waits out a land under way`, () => {
    expect(read([[working], [agent()], [working], [agent({ answeredAt: 2_000 })]], STANDS_MS.finished - 1).news).toBeUndefined();
    expect(read([[working], [agent({ status: `landing` })]], 60_000)).toEqual({ news: undefined, next: undefined });
});

it(`says nothing of an ending already read, or somebody else's to hear`, () => {
    expect(read([[working], [agent({ unread: false })]], 60_000).news).toBeUndefined();
    const run = { startedBy: undefined, origin: { automationId: `nightly`, provider: `schedule` } };
    expect(read([[{ ...working, ...run }], [agent(run)]], 60_000).news).toBeUndefined();
});
