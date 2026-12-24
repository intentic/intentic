import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { RestartResume } from "../../system/restart-resume.js";
import { createRebuildWhenIdle, type RebuildWhenIdle } from "../idle/rebuild-when-idle.js";
import { HOSTED_MACHINE, type HostedSelfDoor, hostedSelfChange } from "../../system/updates/hosted-self-change.js";

// E2: "Rebuild now" cut four agents mid-turn. Asked to wait, the sandbox holds the rebuild until no agent is mid-turn,
// then hands it to the device exactly as the button would, asking the next boot to resume whatever the restart still
// cuts; a device that answers in words instead of restarting leaves nothing asked and says why.

// Agents mid-turn, as the quiet check names them (seams/restart/quiet-holds.ts); what else holds a wait is quiet-wait.test.ts's.
let busy: string[] = [];
const agentsHold = (names: readonly string[]) => (names.length === 0 ? [] : [{ kind: "agents", names: [...names] }]);
let relayed: { host: string; flow: DeviceSandboxFlow }[] = [];
// What the device answers: nothing (the stream dies at the cutover, as a real swap of this sandbox does), or words.
let answer: DeviceFlowLine[] = [];
let asks: string[] = [];
let waiter: RebuildWhenIdle | undefined;

const restartResume: RestartResume = {
    ask: async () => {
        asks.push("ask");
    },
    withdraw: async () => {
        asks.push("withdraw");
    },
    take: async () => false,
    announce: (intent) => {
        asks.push(`announce ${intent.by} ${intent.action}`);
    },
};

const make = (slug: () => string | undefined = () => "work"): RebuildWhenIdle => {
    waiter = createRebuildWhenIdle({
        holds: async () => agentsHold(busy),
        async *relay(host, flow) {
            relayed.push({ host, flow });
            yield* answer;
        },
        restartResume,
        slug,
        logger: { info: () => undefined, warn: () => undefined },
        pollMs: 5,
        now: () => 1_000,
    });
    return waiter;
};

const tick = async (ms = 20): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, ms));
};

afterEach(() => {
    waiter?.stop();
    waiter = undefined;
    busy = [];
    relayed = [];
    answer = [];
    asks = [];
});

test("waits while an agent is mid-turn, naming it, and rebuilds by itself once none is", async () => {
    busy = ["LEDGERLY", "ORCHESTRATOR"];
    const rebuild = make();
    expect(await rebuild.ask({ host: "rog", hash: "approved" })).toBeUndefined();
    await tick();
    expect(relayed).toEqual([]);
    expect(rebuild.state()).toEqual({ host: "rog", hash: "approved", requestedAt: 1_000, phase: "waiting", waitingOn: ["LEDGERLY", "ORCHESTRATOR"], holds: agentsHold(busy) });

    busy = [];
    await tick();
    expect(relayed).toEqual([{ host: "rog", flow: { op: "rebuild", slug: "work", hash: "approved" } }]);
    // The turn that started while it built is cut at the restart, so the next boot is asked to resume it; the stream
    // dying at the cutover never lets this process withdraw that.
    expect(asks).toEqual(["announce daemon rebuild", "ask"]);
    expect(rebuild.state()?.phase).toBe("rebuilding");
});

test("a stream that stopped without a word, with this sandbox still up long after, is said to have lost contact", async () => {
    const rebuild = createRebuildWhenIdle({
        holds: async () => [],
        async *relay() {
            yield { kind: "line", text: "building" } as const;
        },
        restartResume,
        slug: () => "work",
        logger: { info: () => undefined, warn: () => undefined },
        cutoverGraceMs: 10,
        now: () => 1_000,
    });
    waiter = rebuild;
    await rebuild.ask({ host: "rog", hash: "approved" });
    await tick(40);
    expect(rebuild.state()).toMatchObject({ phase: "failed", message: expect.stringContaining("Lost contact with that device") });
});

test("starts at once when nobody is mid-turn, and a started rebuild cannot be withdrawn", async () => {
    // A stream that never ends is a device still building.
    const rebuild = createRebuildWhenIdle({
        holds: async () => [],
        async *relay() {
            await new Promise<never>(() => undefined);
            yield* [];
        },
        restartResume,
        slug: () => "work",
        logger: { info: () => undefined, warn: () => undefined },
        pollMs: 5,
        now: () => 1_000,
    });
    waiter = rebuild;
    await rebuild.ask({ host: "rog", hash: "approved" });
    expect(rebuild.state()).toEqual({ host: "rog", hash: "approved", requestedAt: 1_000, phase: "rebuilding", waitingOn: [], holds: [] });
    expect(rebuild.cancel()).toBe("started");
    expect(rebuild.state()?.phase).toBe("rebuilding");
});

test("a waiting rebuild is withdrawn and never starts", async () => {
    busy = ["LEDGERLY"];
    const rebuild = make();
    await rebuild.ask({ host: "rog", hash: "approved" });
    expect(rebuild.cancel()).toBeUndefined();
    expect(rebuild.state()).toBeUndefined();
    busy = [];
    await tick();
    expect(relayed).toEqual([]);
    expect(asks).toEqual([]);
});

test("a device that refuses leaves nothing asked of the next boot and says why until dismissed", async () => {
    answer = [
        { kind: "line", text: "checking the overlay" },
        { kind: "error", message: "Manage sandboxes is off on rog." },
    ];
    const rebuild = make();
    await rebuild.ask({ host: "rog", hash: "approved" });
    await tick();
    expect(asks).toEqual(["announce daemon rebuild", "ask", "withdraw"]);
    expect(rebuild.state()).toEqual({
        host: "rog",
        hash: "approved",
        requestedAt: 1_000,
        phase: "failed",
        waitingOn: [],
        holds: [],
        message: "Manage sandboxes is off on rog.",
    });
    expect(rebuild.cancel()).toBeUndefined();
    expect(rebuild.state()).toBeUndefined();
});

test("a device with nothing to do answers in words and the ask simply ends", async () => {
    answer = [{ kind: "result", message: "Already running that environment." }];
    const rebuild = make();
    await rebuild.ask({ host: "rog", hash: "approved" });
    await tick();
    expect(asks).toEqual(["announce daemon rebuild", "ask", "withdraw"]);
    expect(rebuild.state()).toBeUndefined();
});

test("a sandbox no device knows by name cannot be asked to rebuild itself", async () => {
    const rebuild = make(() => undefined);
    expect(await rebuild.ask({ host: "rog", hash: "approved" })).toBe("unnamed");
    expect(rebuild.state()).toBeUndefined();
});

// "Apply now": the change goes into the running container, which cuts nobody, so it is handed to the
// device at once whoever is mid-turn, and the next boot is asked nothing.
test("a live apply is handed to the device at once, agents mid-turn or not, and asks nothing of the next boot", async () => {
    busy = ["LEDGERLY"];
    answer = [{ kind: "line", text: "putting layer 1/1 in place" }, { kind: "result", message: "Applied the approved environment" }];
    const apply = make();
    expect(await apply.ask({ host: "rog", hash: "approved", live: true })).toBeUndefined();
    await tick();
    expect(relayed).toEqual([{ host: "rog", flow: { op: "apply", slug: "work", hash: "approved" } }]);
    expect(asks).toEqual([]);
    expect(apply.state()).toBeUndefined();
});

test("a refused live apply says the device's words, marked live, until dismissed", async () => {
    answer = [{ kind: "error", message: "Nothing changed: this change cannot go into the running sandbox." }];
    const apply = make();
    await apply.ask({ host: "rog", hash: "approved", live: true });
    await tick();
    expect(apply.state()).toEqual({
        host: "rog",
        hash: "approved",
        requestedAt: 1_000,
        phase: "failed",
        live: true,
        message: "Nothing changed: this change cannot go into the running sandbox.",
        waitingOn: [],
        holds: [],
    });
    expect(apply.cancel()).toBeUndefined();
    expect(apply.state()).toBeUndefined();
});

test("a failed live apply is said by ic's reason, not by the build ic printed before it", async () => {
    answer = [
        { kind: "line", text: "#9 CACHED" },
        {
            kind: "error",
            message: "That apply failed on this device.\n\n#1 [internal] load build definition\n#9 CACHED\nerror: Nothing changed: this change cannot go into the running sandbox.\n   fix:     rebuild it instead",
        },
    ];
    const apply = make();
    await apply.ask({ host: "rog", hash: "approved", live: true });
    await tick();
    expect(apply.state()?.message).toBe("That apply failed on this device.\n\nNothing changed: this change cannot go into the running sandbox.\n   fix:     rebuild it instead");
});

test("a live apply whose stream just stops is a lost device at once: nothing restarts to explain it", async () => {
    answer = [{ kind: "line", text: "building" }];
    const apply = make();
    await apply.ask({ host: "rog", hash: "approved", live: true });
    await tick();
    expect(apply.state()).toMatchObject({ phase: "failed", live: true, message: expect.stringContaining("during the apply") });
});

// (2026-12-09) A rebuild the relay would refuse whenever it ran (the device's ic would start this sandbox without its Nix
// volume: flows/nix-volume-gate.ts) shows on the card at once, not after waiting out every agent mid-turn.
test("a rebuild the relay would refuse is failed at once with the refusal, nothing relayed and nothing asked of the next boot", async () => {
    busy = ["LEDGERLY"];
    const refusal = 'This sandbox\'s Nix store is on its own volume (intentic-nix-work), and the ic on "rog" (1.444.0) starts a sandbox without that volume.';
    const asked: DeviceSandboxFlow[] = [];
    waiter = createRebuildWhenIdle({
        holds: async () => agentsHold(busy),
        async *relay(host, flow) {
            relayed.push({ host, flow });
            yield* answer;
        },
        refusal: async (_host, flow) => {
            asked.push(flow);
            return refusal;
        },
        restartResume,
        slug: () => "work",
        logger: { info: () => undefined, warn: () => undefined },
        pollMs: 5,
        now: () => 1_000,
    });
    expect(await waiter.ask({ host: "rog", hash: "approved" })).toBeUndefined();
    expect(asked).toEqual([{ op: "rebuild", slug: "work", hash: "approved" }]);
    expect(waiter.state()).toEqual({ host: "rog", hash: "approved", requestedAt: 1_000, phase: "failed", message: refusal, waitingOn: [], holds: [] });
    busy = [];
    await tick();
    expect(relayed).toEqual([]);
    expect(asks).toEqual([]);
    expect(waiter.state()?.phase).toBe("failed");
});

// (2026-12-19) A hosted sandbox's rebuild is the platform's (system/updates/hosted-self-change.ts): the same wait hands it over
// once nobody is mid-turn, the build is followed while it runs, and the swap at its end is the cutover.
describe("on a hosted sandbox, through the platform's door", () => {
    const HASH = "a".repeat(64);
    const building = { state: "building", hash: HASH, startedAt: "2026-12-19T10:00:00.000Z" } as const;
    const hostedWaiter = (door: HostedSelfDoor, sent: unknown[]): RebuildWhenIdle => {
        waiter = createRebuildWhenIdle({
            holds: async () => agentsHold(busy),
            relay: (_host, flow) => {
                sent.push(flow);
                return hostedSelfChange(door, { op: "rebuild", hash: flow.hash ?? "", content: "FROM ghcr.io/intentic/sandbox:stable" });
            },
            restartResume,
            slug: () => HOSTED_MACHINE,
            logger: { info: () => undefined, warn: () => undefined },
            pollMs: 5,
            cutoverGraceMs: 10_000,
            now: () => 1_000,
        });
        return waiter;
    };
    const door = (over: Partial<HostedSelfDoor>): HostedSelfDoor => ({
        change: async () => ({ status: 200, data: { ok: true, change: "build", build: building }, refusal: undefined, body: "" }),
        build: async () => ({ status: 200, data: { build: { ...building, state: "built" }, applied: HASH }, refusal: undefined, body: "" }),
        wait: async () => undefined,
        now: () => 0,
        ...over,
    });

    test("waits for the agents, then asks the platform, and the build's swap leaves the resume ask standing", async () => {
        busy = ["LEDGERLY"];
        const sent: unknown[] = [];
        const rebuild = hostedWaiter(door({}), sent);
        await rebuild.ask({ host: HOSTED_MACHINE, hash: HASH });
        await tick();
        expect(sent).toEqual([]);
        expect(rebuild.state()).toMatchObject({ phase: "waiting", waitingOn: ["LEDGERLY"] });
        busy = [];
        await tick();
        expect(sent).toEqual([{ op: "rebuild", slug: HOSTED_MACHINE, hash: HASH }]);
        expect(asks).toEqual(["announce daemon rebuild", "ask"]);
        expect(rebuild.state()?.phase).toBe("rebuilding");
    });

    test("a platform that refuses says why on the card and asks nothing of the next boot", async () => {
        const sent: unknown[] = [];
        const rebuild = hostedWaiter(door({ change: async () => ({ status: 429, data: undefined, refusal: "this sandbox's environment is already being built", body: "" }) }), sent);
        await rebuild.ask({ host: HOSTED_MACHINE, hash: HASH });
        await tick();
        expect(rebuild.state()).toMatchObject({ phase: "failed", message: "this sandbox's environment is already being built" });
        expect(asks).toEqual(["announce daemon rebuild", "ask", "withdraw"]);
    });
});
