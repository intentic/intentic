import { recordingLogger } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import { answeringFetch } from "../../../http/fetch.testing.js";
import { readSettledUsage } from "./settled-usage.js";

type SettledTurn = Parameters<typeof readSettledUsage>[1];

const oauth: SettledTurn["request"] = { credential: { kind: "claude-oauth", token: "oat-1" }, policy: {} };
const settled: SettledTurn = { provider: "claude", account: "acct", request: oauth, aborted: false };
const FIVE_HOURS = { five_hour: { utilization: 12.4, resets_at: "2026-07-27T18:00:00.000Z" } };

// One settled turn's re-read against an endpoint answering as given: what it filed, parked and asked.
const reread = async (turn: SettledTurn, answer: () => Response, parked = false) => {
    const stores = recordingTurnStores();
    const parks: [string, string, number][] = [];
    const { headroom } = services(stores.overrides);
    const deps = services({
        ...stores.overrides,
        logger: recordingLogger().logger,
        headroom: { ...headroom, parked: async () => parked, park: async (...args) => void parks.push(args) },
    });
    let asked = 0;
    await readSettledUsage(
        deps,
        turn,
        answeringFetch(() => {
            asked += 1;
            return answer();
        }),
    );
    return { filed: stores.writes.headroomRecords, parks, asked };
};

test("a settled turn's re-read files every plan-limit pool it has a reading for under the turn's account", async () => {
    const { filed } = await reread(settled, () => Response.json({ ...FIVE_HOURS, seven_day: { utilization: 98, resets_at: "2026-07-29T09:00:00.000Z" }, seven_day_opus: { utilization: null, resets_at: null } }));
    expect(filed).toMatchObject([
        {
            provider: "claude",
            account: "acct",
            usage: {
                groups: [
                    {
                        windows: [
                            { id: "plan:7d", utilization: 98, resetsAt: Date.parse("2026-07-29T09:00:00.000Z") / 1000 },
                            { id: "plan:5h", utilization: 12.4, resetsAt: Date.parse("2026-07-27T18:00:00.000Z") / 1000 },
                        ],
                    },
                ],
            },
        },
    ]);
});

// An empty list filed would read as "no limits"; and 2026-12-17, read behind the sweep's park, an account's turns kept the
// endpoint refusing for days, so a 429 parks the account for every reader.
test.each<[string, () => Response, [string, string, number][]]>([
    ["refuses", () => Response.json({}, { status: 401 }), []],
    ["answers 429, which parks the account", () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }), [["claude", "acct", 120_000]]],
    ["cannot be reached", () => { throw new Error("usage endpoint timed out"); }, []],
])("nothing is filed when the endpoint %s", async (_case, answer, parked) => {
    const { filed, parks } = await reread(settled, answer);
    expect([filed, parks]).toStrictEqual([[], parked]);
});

test.each<[string, SettledTurn, boolean?]>([
    ["a parked account", settled, true],
    ["a container-env turn, which has no account pools", { ...settled, request: { credential: { kind: "container" }, policy: {} } }],
    ["a sealed request, which is not a turn", { ...settled, request: { ...oauth, policy: { sealed: true } } }],
    ["a stopped turn, which the provider never settled", { ...settled, aborted: true }],
    ["a turn with no account to file under", { ...settled, account: undefined }],
])("the endpoint is never asked for %s", async (_case, turn, parked) => {
    expect((await reread(turn, () => Response.json(FIVE_HOURS), parked)).asked).toBe(0);
});
