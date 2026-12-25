import { AgentAttentionSchema, type AgentSummary, AgentSummarySchema } from "@intentic/sandbox-contract/schemas/agents";
import { type Capability, DeviceConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ProgramReading } from "@intentic/sandbox-contract/policy/device-programs";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { startTurnRun } from "../../agent/run/turn/turn-runs.js";
import { openSpawnedChild, resetSubagents } from "../../agent/subagents/subagents.js";
import { workingNames } from "../../bootstrap/working-now.js";
import type { Services } from "../../composition.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { clearTurnTaint } from "../../guard/turn-taint.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { askHarness, noTo, personGateCases, raisedCard, yesTo } from "../../guard/person-gate.testing.js";
import type { HostGuardDeps } from "../host-guard-deps.js";
import { DeviceToolCallSchema, judgeHostRestart, restartInCall, restartInProgram } from "../host-restart-guard.js";
import { type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { createGuardrailsService } from "../../guardrails/guardrails-service.js";
import { memoryGuardrails } from "../../guardrails/guardrails.testing.js";

// An agent restarting the sandbox it and the rest of the fleet run in, through a device tool or as a shell command: the
// owner is asked on a card naming what it would stop, whenever anything else is in flight. The orchestrator's rebuild
// that cut four agents at once is the case this pins; the sandbox's one answer to "is it busy?" (workingNames) is what
// decides, so a land or a running subagent is cut no more than a turn is. The owner's guardrails ask about a restart
// (Secure) unless a test says otherwise; Comfort's own cases are at the end.

const MACHINE = "rog";
const CALLER = "conv-orchestrator";
const OTHER = "conv-ledgerly";
const IDLE = "conv-finished";
const SHIPPING = "conv-shipping";
const REBUILD = { tool: "swap_sandbox", op: "rebuild", doing: "Rebuild" };
const ASKED = { machine: MACHINE, call: REBUILD, conversationId: CALLER };

const fleet = memoryFleet();
// The caller's turn as its question sees it, and the needs it is kept in.
const h = askHarness({ conversationId: CALLER });

// The board's rows for the three conversations; which of them is mid-turn is the actors' own reading, not this list's.
const summary = (id: string, title: string): AgentSummary =>
    AgentSummarySchema.parse({
        id,
        title,
        status: "idle",
        provider: "claude",
        harness: "native",
        updatedAt: 0,
        // Waiting on nobody, in every way the schema knows.
        attention: AgentAttentionSchema.parse(Object.fromEntries(AgentAttentionSchema.keyof().options.map((kind) => [kind, false]))),
    });

// The device's own "Manage sandboxes on this device" switch, on unless a test says otherwise: a card only goes up for a
// restart the device itself would then carry out.
let sandboxes: "on" | "off" = "on";
const deviceCard = (): Capability => ({
    id: MACHINE,
    kind: "device",
    config: DeviceConfigSchema.parse({ platform: "linux", sandboxes }),
});

// Secure: a restart that would stop someone is asked about.
const SECURE: Partial<Guardrails> = { posture: "secure" };
const guardrails = createGuardrailsService({ store: memoryGuardrails(SECURE) });
const setGuardrails = async (document: Partial<Guardrails>): Promise<void> => {
    await guardrails.update(() => GuardrailsSchema.parse(document));
};
// What the gate told the log, and each time it asked the next boot to resume what the restart cuts.
const logged: string[] = [];
const resumeAsks: number[] = [];

const titledEntry = (id: string, title: string) =>
    ({ id, social: { title: { text: title, source: "user" as const } } }) as ReturnType<Services["agents"]["entry"]>;

const titledEntries = new Map([
    [CALLER, titledEntry(CALLER, "ORCHESTRATOR")],
    [OTHER, titledEntry(OTHER, "LEDGERLY")],
    [IDLE, titledEntry(IDLE, "Done already")],
    [SHIPPING, titledEntry(SHIPPING, "Shipping the docs")],
]);

const services = unstubbed<Services>("services", {
    conversations: fleet.conversations,
    agents: unstubbed<Services["agents"]>("agents", {
        list: () => [summary(CALLER, "ORCHESTRATOR"), summary(OTHER, "LEDGERLY"), summary(IDLE, "Done already"), summary(SHIPPING, "Shipping the docs")],
        entry: (id: string) => titledEntries.get(id),
    }),
    hosts: unstubbed<Services["hosts"]>("hosts", { cardFor: (id: string) => id }),
    capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [deviceCard()] }),
    guardrails,
    logger: unstubbed<Services["logger"]>("logger", {
        info: (_fields: unknown, message?: string) => void logged.push(message ?? ""),
        warn: (_fields: unknown, message?: string) => void logged.push(message ?? ""),
    }),
    sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
        get: async () => ({ ...SandboxSettingsSchema.parse({}), autoResumeOnRestart }),
    }),
});

// What the gate takes from above the host layer, as app.ts fills it.
const guards: HostGuardDeps = {
    asks: h.deps,
    // The daemon's one answer to what a restart would cut, as app.ts fills it.
    working: (except) => workingNames(services, "restart", except),
    // A restart is never put to the judge.
    judge: async () => {
        throw new Error("a restart is not judged");
    },
    resumeAfterRestart: async (at) => void resumeAsks.push(at),
};
// The owner's "pick up again after a restart" switch, off as it ships.
let autoResumeOnRestart = false;

// Each conversation's turn, held open by the real pump until the test ends it; the caller's is attended.
const ends = new Map<string, () => void>();
const liveTurn = (conversationId: string): void => {
    const held = new Promise<void>((resolve) => ends.set(conversationId, resolve));
    startTurnRun(
        { conversations: fleet.conversations, events: createDomainEvents(() => {}) },
        async function* pump() {
            await held;
            yield { kind: "done" } as const;
        },
        { conversationId, prompt: "work" },
    );
};
const endTurn = async (conversationId: string): Promise<void> => {
    ends.get(conversationId)?.();
    await turnRunOf(fleet.conversations, conversationId)?.waitUntilFinished();
};

// The card the gate raised on the caller's turn, once it is up.
const cardUp = async () => {
    const card = await raisedCard(h);
    if (card.kind !== "permission") {
        throw new Error(`the gate raised a ${card.kind}, not a permission card`);
    }
    return card;
};

beforeEach(async () => {
    await setGuardrails(SECURE);
    h.reset();
    logged.length = 0;
    resumeAsks.length = 0;
    liveTurn(CALLER);
});

afterEach(async () => {
    await endTurn(CALLER);
    await endTurn(OTHER);
    await endTurn(IDLE);
    clearTurnTaint(CALLER);
    resetSubagents(fleet.conversations);
    autoResumeOnRestart = false;
    sandboxes = "on";
});

describe("which calls restart this sandbox", () => {
    // As the bridge hands it over: a JSON-RPC message, parsed by the gate's own schema.
    const opIn = (name: string, args: Record<string, string | number | boolean>, own: string | undefined = "work") =>
        restartInCall(DeviceToolCallSchema.parse({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }), own)?.op;

    it.each([
        ["swap_sandbox", { op: "rebuild", slug: "work", hash: "abc" }, "rebuild"],
        ["swap_sandbox", { op: "update", slug: "work" }, "update"],
        ["swap_sandbox", { op: "rollback", slug: "work" }, "rollback"],
        ["manage_sandbox", { op: "stop", slug: "work" }, "stop"],
        ["manage_sandbox", { op: "restart", slug: "work" }, "restart"],
        ["remove_sandbox", { slug: "work" }, "remove"],
        ["reshape_sandbox", { slug: "work", when: "now", cpus: 4 }, "now"],
        // On Intentic OS a reboot of the machine stops every sandbox on it, and names none.
        ["os_reboot", {}, "os-reboot"],
        ["os_update", { op: "apply" }, "os-update"],
        ["os_rollback", { apply: true }, "os-rollback"],
    ] as const)("%s %j does, and not where this daemon has no slug of its own to protect", (name, args, op) => {
        expect(opIn(name, args)).toBe(op);
        expect(restartInCall(DeviceToolCallSchema.parse({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }), undefined)).toBeUndefined();
    });

    it.each([
        ["swap_sandbox", { op: "rebuild", slug: "other" }],
        ["swap_sandbox", { op: "prepare", slug: "work" }],
        ["manage_sandbox", { op: "start", slug: "work" }],
        ["reshape_sandbox", { slug: "work", when: "nextRestart" }],
        ["os_update", { op: "stage" }],
        ["os_rollback", { apply: false }],
    ] as const)("%s %j stops no turn here", (name, args) => {
        expect(opIn(name, args)).toBeUndefined();
    });
});

it("a restart with nobody else working is forwarded: the caller alone is stopped, and it chose to be", async () => {
    expect(await judgeHostRestart(services, guards, ASKED)).toBeUndefined();
    expect(h.raised()).toEqual([]);
});

describe("while another agent is mid-turn, the card", () => {
    beforeEach(() => liveTurn(OTHER));

    personGateCases({
        harness: h,
        call: (signal) => judgeHostRestart(services, guards, ASKED, signal === undefined ? undefined : 20),
        ran: (answer) => answer === undefined,
        said: (answer) => answer?.refusal ?? "",
        standing: "none",
    });

    it("names who it stops, and says they pick up by themselves where the owner turned that on", async () => {
        autoResumeOnRestart = true;
        liveTurn(IDLE);
        const judged = judgeHostRestart(services, guards, ASKED);
        const card = await cardUp();
        expect(card.description).toContain("stops the 2 agents working in it now: LEDGERLY, Done already. They pick up again by themselves");
        await h.reply(yesTo(card));
        expect(await judged).toBeUndefined();
    });
});

describe("work that is not a turn", () => {
    // A land holds nothing the turn pump knows of, which is why the guard's own list of turns once cut it unasked.
    it("asks about a land in flight, and names it, though no turn is running", async () => {
        let finishLanding = (): void => {};
        const landing = fleet.conversations.withLandLease(
            SHIPPING,
            () =>
                new Promise<void>((resolve) => {
                    finishLanding = resolve;
                }),
        );
        try {
            const judged = judgeHostRestart(services, guards, ASKED);
            const card = await cardUp();
            expect(card.description).toContain("stops the agent working in it now: Shipping the docs. Its work is kept");
            expect(await h.reply(yesTo(card))).toBe("settled");
            expect(await judged).toBeUndefined();
        } finally {
            finishLanding();
            await landing;
        }
    });
});

describe("a running subagent", () => {
    // Started by another conversation's turn, and one that is the caller itself (a spawned child restarting the ground it runs on).
    const startedBy = (conversationId: string, id: string, description: string): void =>
        openSpawnedChild({ conversationId, conversations: fleet.conversations, subagentsDir: undefined }, { id, description });

    it("holds the restart like a turn does, and the caller's own record is not other work", () => {
        startedBy(OTHER, "conv-child", "Port the parser");
        startedBy(OTHER, CALLER, "Run the migration");
        expect(workingNames(services, "restart").toSorted()).toEqual(["ORCHESTRATOR", "Port the parser", "Run the migration"]);
        expect(workingNames(services, "restart", CALLER)).toEqual(["Port the parser"]);
    });
});

describe("the same restart spelled as a shell command", () => {
    const OWN = { slug: "work", container: "intentic-sandbox-work" };
    const SHELL = { tool: "run_command", op: "restart", doing: "Restart", commandLine: "ic sandbox restart work" };
    const opOf = (command: string, own: typeof OWN | undefined = OWN, kind: ProgramReading["kind"] = "command") =>
        restartInProgram({ tool: "run_command", kind, commandLine: command }, own)?.op;

    // Which commands stop a sandbox, and which sandbox they may reach, is the contract's (policy/sandbox-power.ts).
    it("is read off a command that may reach this sandbox, and never off a phone's shell or a start", () => {
        expect(["ic sandbox restart work", "ic sandbox update", "docker stop intentic-sandbox-work", "docker stop $(docker ps -q)"].map((line) => opOf(line))).toEqual(["restart", "update", "stop", "stop"]);
        expect(["ic sandbox restart other", "docker restart postgres", "ic sandbox start work"].map((line) => opOf(line))).toEqual([undefined, undefined, undefined]);
        expect(opOf("docker stop intentic-sandbox-work", OWN, "phone-command")).toBeUndefined();
        expect(restartInProgram({ tool: "run_command", kind: "command", commandLine: "ic sandbox restart work" }, undefined)).toBeUndefined();
    });

    it("keeps the owner's answer for that command alone", async () => {
        liveTurn(OTHER);
        expect(await judgeHostRestart(services, guards, { machine: MACHINE, call: SHELL, conversationId: CALLER }, 20)).toMatchObject({
            refusal: expect.stringMatching(/^Still waiting for the owner/),
        });
        const card = await cardUp();
        expect(card.program).toMatchObject({ text: SHELL.commandLine });
        expect(await h.reply(yesTo(card))).toBe("settled");
        // The same restart from another command is a different call, asked about afresh.
        const other = { ...SHELL, commandLine: "ic sandbox restart work --no-resume" };
        expect(await judgeHostRestart(services, guards, { machine: MACHINE, call: other, conversationId: CALLER }, 20)).toMatchObject({
            refusal: expect.stringMatching(/^Still waiting for the owner/),
        });
        expect(await judgeHostRestart(services, guards, { machine: MACHINE, call: SHELL, conversationId: CALLER }, 20)).toBeUndefined();
    });
});

it("is refused at once, in every posture and with no card, while the device's own switch is off", async () => {
    liveTurn(OTHER);
    sandboxes = "off";
    for (const posture of [SECURE, {}]) {
        await setGuardrails(posture);
        expect(await judgeHostRestart(services, guards, ASKED)).toMatchObject({ refusal: expect.stringContaining('"Manage sandboxes on this device" switch is off') });
    }
    expect(h.raised()).toEqual([]);
    expect(resumeAsks).toEqual([]);
});

// (2026-12-02) The owner's guardrail for `sandbox.restart`: Comfort lets a restart through with no card, and the turns it
// cuts run again after it whatever autoResumeOnRestart says; the device's own switch stays the floor.
describe("the owner's guardrails", () => {
    beforeEach(() => liveTurn(OTHER));

    it("Comfort restarts with no card while another agent works, asks the next boot to resume what it cuts, and logs why", async () => {
        await setGuardrails({});
        expect(await judgeHostRestart(services, guards, ASKED)).toBeUndefined();
        expect(h.raised()).toEqual([]);
        expect(resumeAsks).toHaveLength(1);
        expect(logged).toEqual([expect.stringContaining("by the sandbox's guardrail posture")]);
    });

    it("the owner's answer for restarts beats Comfort: it is asked about on a card", async () => {
        await setGuardrails({ useCases: { "sandbox.restart": "ask" } });
        const judged = judgeHostRestart(services, guards, ASKED);
        expect((await cardUp()).title).toBe("Rebuild this sandbox now?");
        expect(resumeAsks).toEqual([]);
        expect(await h.reply(noTo(await cardUp()))).toBe("settled");
        expect(await judged).toMatchObject({ refusal: expect.stringContaining("The owner declined") });
    });
});
