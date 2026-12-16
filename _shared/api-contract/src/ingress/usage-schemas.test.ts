import { PLATFORM_INGRESS } from "./routes.js";
import {
    type SandboxUsage,
    SandboxUsageSchema,
    USAGE_APPROVAL_KINDS,
    USAGE_CONNECTION_KINDS,
    USAGE_HARNESSES,
    USAGE_PROVIDERS,
    USAGE_RUN_OUTCOMES,
    USAGE_RUNTIMES,
    USAGE_STARTERS,
    USAGE_TRIGGER_KINDS,
    USAGE_TURN_OUTCOMES,
} from "./usage-schemas.js";

// The smallest summary there is: a day with nothing counted.
const empty = {
    day: "2026-12-14",
    version: "1.2.3",
    turns: { runtime: {}, harness: {}, provider: {}, outcome: {}, startedBy: {}, extension: {}, otherExtension: 0 },
    extensions: { calls: {}, otherCalls: 0, enabled: [], otherEnabled: 0 },
    skills: { loads: {}, otherLoads: 0 },
    automations: { runs: {}, enabled: {} },
    approvals: {
        filed: { post: 0, action: 0 },
        approved: { post: 0, action: 0 },
        rejected: { post: 0, action: 0 },
        done: { post: 0, action: 0 },
        failed: { post: 0, action: 0 },
        waiting: { post: 0, action: 0 },
    },
    hookSets: { approved: 0, dismissed: 0 },
    heldWakes: { approved: 0, rejected: 0, countdown: 0 },
    connections: {},
} satisfies SandboxUsage;

test("every member of every closed set is a key the platform reads", () => {
    const sets = [USAGE_RUNTIMES, USAGE_HARNESSES, USAGE_PROVIDERS, USAGE_TURN_OUTCOMES, USAGE_STARTERS, USAGE_TRIGGER_KINDS, USAGE_RUN_OUTCOMES, USAGE_CONNECTION_KINDS];
    for (const set of sets) {
        const counts = Object.fromEntries(set.map((key) => [key, 1]));
        expect(SandboxUsageSchema.safeParse({ ...empty, connections: counts }).success, set.join(",")).toBe(true);
    }
    expect(USAGE_APPROVAL_KINDS).toEqual(["post", "action"]);
});

test("a summary parses, and the route that takes it is a connect-token call", () => {
    expect(SandboxUsageSchema.parse(empty)).toEqual(empty);
    expect(PLATFORM_INGRESS.sandboxUsage).toMatchObject({ method: "POST", path: "/sandbox/usage", auth: "connect" });
});

test("a name outside what Intentic publishes is refused wherever it could ride", () => {
    const named = [
        // An owner's extension, as the id of calls or of turns spent for it.
        { ...empty, extensions: { ...empty.extensions, calls: { "acme.billing": { "GET /settings": 1 } } } },
        { ...empty, turns: { ...empty.turns, extension: { "acme.billing": 1 } } },
        { ...empty, extensions: { ...empty.extensions, enabled: ["acme.billing"] } },
        // A free-text key where a closed set's member goes.
        { ...empty, automations: { ...empty.automations, enabled: { "Invoice reminders for ACME": 1 } } },
        // A field the schema does not know.
        { ...empty, automationNames: ["Invoice reminders"] },
    ];
    for (const body of named) {
        expect(SandboxUsageSchema.safeParse(body).success).toBe(false);
    }
});
