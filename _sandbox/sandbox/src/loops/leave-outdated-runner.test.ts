import { isolatedAgent } from "../conversations/registry/agents-store.testing.js";
import { RUNNER_PREP_FAILED } from "../runners/runner-dispatch.js";
import type { DomainEventMap } from "../seams/domain-events.js";
import type { TurnInput } from "../seams/turn-starter.js";
import { type LeaveOutdatedDeps, onRunRefused } from "./leave-outdated-runner.js";

const REFUSED = `${RUNNER_PREP_FAILED}: the runner "omen" runs an older build (1.485.0), which would drop this turn's role, permissions or resume context. Nothing was sent there. Its release channel has no newer build yet. Update it (Devices, its Update button), or move this conversation here to go on in this sandbox.`;
const onRunner = (extra: object = {}) =>
    isolatedAgent([], { id: "breeze-4vhr", profile: { provider: "claude", harness: "native", model: "claude-opus-5-6" }, placement: { kind: "worktree", branch: "agent/breeze-4vhr", repos: [], runner: "omen" }, ...extra });

const settledOf = (extra: Partial<DomainEventMap["run.settled"]> = {}): DomainEventMap["run.settled"] => ({
    conversationId: "breeze-4vhr",
    run: "r1",
    actor: undefined,
    speaker: undefined,
    failure: REFUSED,
    closing: "",
    ...extra,
});

const harness = (over: Partial<LeaveOutdatedDeps> = {}) => {
    const did: string[] = [];
    const started: TurnInput[] = [];
    const deps: LeaveOutdatedDeps = {
        entryOf: () => onRunner(),
        busy: () => false,
        losesWork: () => false,
        moveHere: async (id) => did.push(`move ${id}`),
        start: async (turn) => {
            did.push("start");
            started.push(turn);
            return { id: "r2", async *frames () {} };
        },
        logger: { info: () => undefined, warn: () => undefined },
        ...over,
    };
    return { deps, did, started };
};

test("a conversation its runner's build refused is moved here and carried on in a fresh session", async () => {
    const { deps, did, started } = harness();
    expect(await onRunRefused(deps, settledOf())).toBe(true);
    expect(did).toEqual(["move breeze-4vhr", "start"]);
    expect(started[0]).toMatchObject({ conversationId: "breeze-4vhr", resume: "continued", agent: "claude" });
    expect(started[0]?.sessionId).toBeUndefined();
});

test("one that cannot be moved stays on its refusal, and nothing is started", async () => {
    const { deps, did } = harness({
        moveHere: async () => {
            throw new Error("the runner is offline");
        },
    });
    expect(await onRunRefused(deps, settledOf())).toBe(false);
    expect(did).toEqual([]);
});

test.each<[string, Partial<LeaveOutdatedDeps>, Partial<DomainEventMap["run.settled"]>]>([
    ["a turn that ended well", {}, { failure: undefined }],
    ["any other failed preparation", {}, { failure: `${RUNNER_PREP_FAILED}: the disk is full. Nothing ran there.` }],
    ["a stopped turn", {}, { stopped: true }],
    ["one with something else to go next", { busy: () => true }, {}],
    ["one a move would cost work on the runner", { losesWork: (_id, runner) => runner === "omen" }, {}],
    ["an archived one", { entryOf: () => onRunner({ archivedAt: 1 }) }, {}],
    ["one that is here already", { entryOf: () => isolatedAgent([], { id: "breeze-4vhr" }) }, {}],
])("leaves %s where it is", async (_what, over, extra) => {
    const { deps, did } = harness(over);
    expect(await onRunRefused(deps, settledOf(extra))).toBe(false);
    expect(did).toEqual([]);
});
