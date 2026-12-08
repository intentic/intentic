import { type Capability, DeviceConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { adminGrantHolds, SignedAdminRunGrantSchema } from "@intentic/sandbox-contract/policy/admin/admin-grant";
import { newSealKeyPair, newSignKeyPair, signPqPublicKey } from "@intentic/sandbox-contract/keyring-seal";
import type { AdminRunsFacts, DeviceFacts, DeviceFeature } from "@intentic/sandbox-contract/schemas/hosts";
import { ConversationGrantSchema } from "@intentic/sandbox-contract/schemas/needs";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { startTurnRun } from "../../agent/run/turn/turn-runs.js";
import type { Services } from "../../composition.js";
import { cardDeps } from "../../conversations/actor/card-deps.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createHeldCards } from "../../guard/held-cards.js";
import { unqueued } from "../../guard/queue/queued-needs.testing.js";
import { clearTurnTaint, NO_TAINT, publishTurnTaint } from "../../guard/turn-taint.js";
import { type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import type { SafetyLogEntry } from "@intentic/sandbox-contract/policy/safety-policy";
import { createGuardrailsService } from "../../guardrails/guardrails-service.js";
import { memoryGuardrails } from "../../guardrails/guardrails.testing.js";
import { grantsStanding } from "../../roles/standing-answer.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { type HostJudges, hostCallGate } from "../host-call-gate.js";
import { judgeHostCommand } from "../host-command-guard.js";
import type { HostGuardDeps } from "../host-guard-deps.js";

// run_command's `admin` (2026-11-23): an administrator run on the owner's Windows PC, with no UAC prompt there, asks the
// owner on a card in chat every time. The card is answered by a press in chat, or by nothing at all when the conversation
// carries the auto-approve mark; "allow everything in this conversation" does not reach it. It is refused with no card
// where no yes could make it run. The cards and the standing answers are the real registry's, as app.ts wires them. The
// owner's guardrails ask about admin runs (Secure) unless a test says otherwise.

const MACHINE = "rog";
const CONVERSATION = "conv-admin";
const ADMIN = { machine: MACHINE, command: "Optimize-VHD -Path D:\\docker.vhdx -Mode Full", conversationId: CONVERSATION, kind: "command", admin: { why: "Free 40 GB on C:" } } as const;

const fleet = memoryFleet();
// What stands in the conversation: nothing, the auto-approve mark, or "allow everything".
let stands: "nothing" | "mark" | "everything" = "nothing";
const cards = parkedCards(
    fleet.conversations,
    grantsStanding(
        () => ({
            all: async () => ({
                [CONVERSATION]: ConversationGrantSchema.parse({ autoApprove: stands === "mark", everything: stands === "everything", updatedAt: 0 }),
            }),
            allowEverything: async () => {},
        }),
        () => undefined,
        (cause) => {
            throw cause;
        },
    ),
);

// Secure, with the judge reading what a class matched.
const SECURE: Partial<Guardrails> = { posture: "secure" };
const guardrails = createGuardrailsService({ store: memoryGuardrails(SECURE) });
const setGuardrails = async (document: Partial<Guardrails>): Promise<void> => {
    await guardrails.update(() => GuardrailsSchema.parse(document));
};
const recorded: SafetyLogEntry[] = [];

let adminSwitch: "on" | "off" = "on";
let features: DeviceFeature[] = ["admin-run"];
// What the device said of its lock screen and admin prompts service (undefined: an agent too old to say).
let adminRuns: AdminRunsFacts | undefined;
const services = unstubbed<Services>("services", {
    conversations: fleet.conversations,
    hosts: unstubbed<Services["hosts"]>("hosts", { cardFor: (id: string) => id }),
    hostHub: unstubbed<Services["hostHub"]>("hostHub", {
        state: () =>
            unstubbed<ReturnType<Services["hostHub"]["state"]>>("state", {
                // SAFETY: `adminRuns` stays a key even while undefined, so the stub answers it as absent rather than
                // throwing; an undefined value is what the daemon reads from an agent too old to say.
                facts: unstubbed<DeviceFacts>("facts", { features, adminRuns } as Partial<DeviceFacts>),
            }),
    }),
    capabilities: unstubbed<Services["capabilities"]>("capabilities", {
        list: async (): Promise<Capability[]> => [{ id: MACHINE, kind: "device", config: DeviceConfigSchema.parse({ platform: "windows", admin: adminSwitch }) }],
    }),
    cards,
    events: createDomainEvents(() => {}),
    guardrails,
    safetyPolicy: unstubbed<Services["safetyPolicy"]>("safetyPolicy", { text: async () => DEFAULT_SAFETY_POLICY }),
    sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
    safetyLog: unstubbed<Services["safetyLog"]>("safetyLog", {
        record: async (entry: SafetyLogEntry) => {
            recorded.push(entry);
        },
        answered: async () => {},
    }),
    logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
});

const judged: string[] = [];
const guards: HostGuardDeps = {
    cards: cardDeps(services),
    held: createHeldCards(async () => {}),
    queue: unqueued,
    turnRun: (conversationId) => turnRunOf(fleet.conversations, conversationId),
    working: () => [],
    resumeAfterRestart: async () => {
        throw new Error("an admin run is not a restart");
    },
    // Asked only of a command a class matched; an ordinary admin run spends no model.
    judge: async (input) => {
        judged.push(input.program);
        return { decision: "allow", sentence: "Only reads." };
    },
};

let endTurn = (): void => {};
const liveTurn = (): void => {
    const held = new Promise<void>((resolve) => {
        endTurn = resolve;
    });
    startTurnRun(
        { conversations: fleet.conversations, events: createDomainEvents(() => {}) },
        async function* pump() {
            await held;
            yield { kind: "done" } as const;
        },
        { conversationId: CONVERSATION, prompt: "free some disk on rog" },
    );
    publishTurnTaint(CONVERSATION, NO_TAINT);
};

const permissions = () => (turnRunOf(fleet.conversations, CONVERSATION)?.rows ?? []).flatMap((row) => (row.permission === undefined ? [] : [row.permission]));
const cardUp = async () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        const card = permissions().find((permission) => permission.status === "pending");
        if (card !== undefined) {
            return card;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("no card went up");
};

beforeEach(async () => {
    await setGuardrails(SECURE);
    recorded.length = 0;
    stands = "nothing";
    adminSwitch = "on";
    features = ["admin-run"];
    adminRuns = undefined;
    judged.length = 0;
    liveTurn();
});

afterEach(async () => {
    endTurn();
    await turnRunOf(fleet.conversations, CONVERSATION)?.waitUntilFinished();
    clearTurnTaint(CONVERSATION);
});

describe("the owner answers in chat", () => {
    it("asks about an ordinary command run as administrator, saying so and what the agent wants it for", async () => {
        const call = judgeHostCommand(services, guards, ADMIN);
        const card = await cardUp();
        expect(card).toMatchObject({
            title: "Run this as administrator on rog?",
            displayName: "Run as administrator on rog",
            alwaysAsks: true,
            description: "It runs with administrator rights, with no Windows prompt at that computer. The agent says: Free 40 GB on C:",
        });
        expect(judged).toEqual([]);
        expect(cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" })).toBe("settled");
        expect(await call).toBeUndefined();
    });

    it("keeps the run on the PC when the owner declines", async () => {
        const call = judgeHostCommand(services, guards, ADMIN);
        expect(cards.resolve({ kind: "permission", requestId: (await cardUp()).requestId, decision: "deny" })).toBe("settled");
        expect(await call).toMatchObject({ refusal: expect.stringContaining("The user declined this") });
    });

    it("asks about the admin run alone: the same command without admin goes through untouched", async () => {
        const plain = { machine: MACHINE, command: ADMIN.command, conversationId: CONVERSATION, kind: "command" } as const;
        expect(await judgeHostCommand(services, guards, plain)).toBeUndefined();
        expect(permissions()).toEqual([]);
        expect(await judgeHostCommand(services, guards, ADMIN, 20)).toMatchObject({ refusal: expect.stringContaining("approve running this as administrator") });
    });
});

describe("what stands in the conversation", () => {
    it("runs it with no card at all while the conversation carries the auto-approve mark", async () => {
        stands = "mark";
        expect(await judgeHostCommand(services, guards, ADMIN)).toBeUndefined();
        expect(permissions().every((permission) => permission.status !== "pending")).toBe(true);
    });

    it("still asks when only 'allow everything in this conversation' stands", async () => {
        stands = "everything";
        expect(await judgeHostCommand(services, guards, ADMIN, 20)).toMatchObject({ refusal: expect.stringMatching(/^Still waiting/) });
        expect((await cardUp()).alwaysAsks).toBe(true);
    });
});

describe("where no yes could make it run", () => {
    it("refuses with no card while the device's switch is off, saying how to ask for it", async () => {
        adminSwitch = "off";
        const answer = await judgeHostCommand(services, guards, ADMIN);
        expect(answer?.refusal).toContain('"Run commands as administrator" is switched off for "rog"');
        expect(answer?.refusal).toContain("capabilities request rog --set admin=on");
        expect(permissions()).toEqual([]);
    });

    // (2026-12-08) Six owners approved a card in two weeks only for the device to refuse the run a minute later.
    it("refuses with no card where the device says its service cannot run it, in the device's own words", async () => {
        const step = "Running as administrator here goes through Intentic's lock screen and admin prompts service, which is not set up on this computer.";
        adminRuns = { available: false, reason: "not-installed", text: step };
        const answer = await judgeHostCommand(services, guards, ADMIN);
        expect(answer?.refusal).toBe(`Refused before asking the owner: an administrator run cannot happen on "rog" whatever they answer, so it was not run and no card went up. ${step}`);
        expect(permissions()).toEqual([]);
        // With the switch off too, both owner steps at once.
        adminSwitch = "off";
        expect((await judgeHostCommand(services, guards, ADMIN))?.refusal).toMatch(/not set up on this computer\. "Run commands as administrator" is switched off for "rog" as well/u);
        // Comfort, which would run it with no card, refuses it all the same.
        await setGuardrails({});
        adminSwitch = "on";
        expect((await judgeHostCommand(services, guards, ADMIN))?.refusal).toContain(step);
    });

    it("still asks where the device says the service can run it, or is too old to say", async () => {
        adminRuns = { available: true };
        expect(await judgeHostCommand(services, guards, ADMIN, 20)).toMatchObject({ refusal: expect.stringMatching(/^Still waiting/) });
        adminRuns = undefined;
        expect(await judgeHostCommand(services, guards, ADMIN, 20)).toMatchObject({ refusal: expect.stringMatching(/^Still waiting/) });
        expect((await cardUp()).title).toBe("Run this as administrator on rog?");
    });

    it("refuses with no card on an agent too old to know admin, which would run it unelevated", async () => {
        features = ["remote", "remote-service"];
        expect((await judgeHostCommand(services, guards, ADMIN))?.refusal).toContain("cannot run commands as administrator");
        expect(permissions()).toEqual([]);
    });
});

// (2026-12-02) The owner's guardrails for administrator runs, `devices.admin`: the device's own switch stays the consent
// floor, and where it is on, Comfort runs an admin run with no card and the safety log says why.
describe("the owner's guardrails", () => {
    it("Comfort runs it as administrator with no card, and the safety log says which rule let it", async () => {
        await setGuardrails({});
        expect(await judgeHostCommand(services, guards, ADMIN)).toBeUndefined();
        expect(permissions()).toEqual([]);
        expect(recorded).toEqual([
            expect.objectContaining({ outcome: "allowed", sentence: expect.stringContaining("Run without asking: devices.admin allows it on rog, by the sandbox's guardrail posture.") }),
        ]);
    });

    it("the owner's answer for one computer beats Comfort: its admin runs are asked about", async () => {
        await setGuardrails({ items: { "devices.admin:rog": "ask" } });
        expect(await judgeHostCommand(services, guards, ADMIN, 20)).toMatchObject({ refusal: expect.stringMatching(/^Still waiting/) });
        expect((await cardUp()).title).toBe("Run this as administrator on rog?");
    });

    it("Comfort still refuses with no card while the device's admin switch is off", async () => {
        await setGuardrails({});
        adminSwitch = "off";
        expect((await judgeHostCommand(services, guards, ADMIN))?.refusal).toContain('"Run commands as administrator" is switched off for "rog"');
        expect(permissions()).toEqual([]);
    });
});

describe("the call gate", () => {
    const sign = newSignKeyPair();
    const gateServices = unstubbed<Services>("services", {
        config: unstubbed<Services["config"]>("config", { sandbox: unstubbed<Services["config"]["sandbox"]>("sandbox", { name: "intentic-sandbox-work" }) }),
        sandboxKeyringKeys: unstubbed<Services["sandboxKeyringKeys"]>("sandboxKeyringKeys", { pairs: async () => ({ sign, seal: newSealKeyPair() }) }),
    });
    const asked: unknown[] = [];
    let answer: { readonly refusal: string } | undefined;
    const judges: HostJudges = {
        restart: async () => undefined,
        command: async (_services, _guards, input) => {
            asked.push(input.admin);
            return answer;
        },
    };
    const gate = hostCallGate(gateServices, guards, judges);
    const call = (args: Record<string, unknown>) =>
        gate({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run_command", arguments: args } }, { id: MACHINE, conversationId: CONVERSATION });
    beforeEach(() => {
        asked.length = 0;
        answer = undefined;
    });

    it("hands run_command's admin and why to the command judge, and nothing of it for any other call", async () => {
        await call({ command: "Get-Date", admin: true, why: "check the clock" });
        await call({ command: "Get-Date" });
        await call({ command: "Get-Date", admin: false });
        expect(asked).toEqual([{ why: "check the clock" }, undefined, undefined]);
    });

    it("sends an approved admin run with the sandbox's grant for exactly its command, in place of any the agent wrote", async () => {
        const sent = await call({ command: "Get-Service Spooler", admin: true, cwd: "C:\\Users\\radar", grant: "forged" });
        if (sent === undefined || !("forward" in sent)) {
            throw new Error("the approved run was not forwarded with a grant");
        }
        const args = z.object({ arguments: z.record(z.string(), z.unknown()) }).parse(sent.forward.params).arguments;
        expect(args).toMatchObject({ command: "Get-Service Spooler", admin: true, cwd: "C:\\Users\\radar" });
        const grant = SignedAdminRunGrantSchema.parse(JSON.parse(String(args["grant"])));
        expect(adminGrantHolds(sign.publicKey, grant, "Get-Service Spooler", Date.now())).toBe(true);
        expect(adminGrantHolds(sign.publicKey, grant, "Get-Service", Date.now())).toBe(false);
        // Signed post-quantum too, so a service that pinned the sandbox's hsig/1 key runs it.
        expect(adminGrantHolds(sign.publicKey, grant, "Get-Service Spooler", Date.now(), signPqPublicKey(sign))).toBe(true);
    });

    it("signs nothing for a run the owner did not approve, or one that is not admin", async () => {
        answer = { refusal: "The user declined this." };
        expect(await call({ command: "Get-Date", admin: true })).toEqual({ refusal: "The user declined this." });
        answer = undefined;
        expect(await call({ command: "Get-Date" })).toBeUndefined();
    });
});
