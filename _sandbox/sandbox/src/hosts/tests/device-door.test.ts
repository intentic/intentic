import { DeviceConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import { startTurnRun } from "../../agent/run/turn/turn-runs.js";
import { cardDeps } from "../../conversations/actor/card-deps.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createHeldCards } from "../../guard/held-cards.js";
import { unqueued } from "../../guard/queue/queued-needs.testing.js";
import { clearTurnTaint, NO_TAINT, publishTurnTaint } from "../../guard/turn-taint.js";
import { createGuardrailsService } from "../../guardrails/guardrails-service.js";
import { memoryGuardrails } from "../../guardrails/guardrails.testing.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { opt } from "../../opt.js";
import { hostCallGate } from "../host-call-gate.js";
import type { HostGuardDeps } from "../host-guard-deps.js";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { createRunGrants } from "../device-door.js";
import { createDeviceDoorRoutes, type DeviceDoorServices, refusalFor, type DoorServices } from "../device-door.routes.js";
import { provenTurnHeaders } from "../../seams/workload-stamp.testing.js";

// Who may act on one of the owner's computers from a shell: an agent whose live turn mounts that computer, or a run the
// owner started from the editor, for its one computer, while it lasts.

test("a run grant lets its one computer be acted on until it is revoked or its hours run out", () => {
    let now = 1_000;
    const grants = createRunGrants(() => now);
    const grant = grants.mint("rog");
    expect(grants.allows(grant, "rog")).toBe(true);
    expect(grants.allows(grant, "omen")).toBe(false);
    expect(grants.allows("not-a-grant", "rog")).toBe(false);
    now += 4 * 60 * 60 * 1000 + 1;
    expect(grants.allows(grant, "rog")).toBe(false);
    const again = grants.mint("rog");
    grants.revoke(again);
    expect(grants.allows(again, "rog")).toBe(false);
});

const services = (grants = createRunGrants()): DoorServices =>
    ({
        conversations: { live: () => [] } as unknown as Services["conversations"],
        turnMounts: { reaches: (conversation: string, target: { id: string }) => conversation === "conv-a" && target.id === "rog" },
        hostHub: {},
        runGrants: grants,
    }) as unknown as DoorServices;

const ask = async (door: DoorServices, device: string, headers: Record<string, string>): Promise<{ status: number; error?: string }> => {
    const app = new Hono<AppEnv>();
    app.get("/:device", (c) => {
        const refused = refusalFor(door, c, c.req.param("device"));
        return refused === undefined ? c.json({ ok: true }) : c.json({ error: refused.error }, refused.status);
    });
    const response = await app.request(`/${device}`, { headers });
    return { status: response.status, ...((await response.json()) as { error?: string }) };
};

test("an agent's shell reaches only the computers its own live turn mounts", async () => {
    const door = services();
    expect((await ask(door, "rog", provenTurnHeaders("conv-a"))).status).toBe(200);
    expect(await ask(door, "omen", provenTurnHeaders("conv-a"))).toMatchObject({ status: 403, error: expect.stringContaining(`"omen"`) });
    expect((await ask(door, "rog", provenTurnHeaders("conv-b"))).status).toBe(403);
});

// Every turn presents the same agent token, so the name alone once let conv-b act as conv-a, which mounts rog.
test("a conversation named without its turn's proof is refused, even one that mounts the computer", async () => {
    const door = services();
    const refusal = { status: 403, error: expect.stringContaining('names conversation "conv-a" without the proof its turn carries') };
    expect(await ask(door, "rog", { "x-intentic-conversation": "conv-a" })).toEqual(refusal);
    expect(await ask(door, "rog", { "x-intentic-conversation": "conv-a", "x-intentic-turn-proof": provenTurnHeaders("conv-b")["x-intentic-turn-proof"] })).toEqual(refusal);
});

// An agent that unset its stamp makes the same call as a shell naming none; the one live turn is not read into it.
test("a shell naming no conversation is refused without asking which turns are live", async () => {
    // Any read of the live turns throws, naming what it reached for.
    const door: DoorServices = { ...services(), conversations: unstubbed<Services["conversations"]>("conversations", {}) };
    expect(await ask(door, "rog", {})).toEqual({ status: 400, error: "no conversation named: run this from an agent's shell, or from a run started in the editor" });
});

test("a run from the editor reaches its own computer by its grant, and a grant decides alone when it is sent", async () => {
    const grants = createRunGrants();
    const door = services(grants);
    const grant = grants.mint("omen");
    expect((await ask(door, "omen", { "x-intentic-run-grant": grant })).status).toBe(200);
    // A grant for one computer is not a key to another, even with a conversation that mounts it beside it.
    expect((await ask(door, "rog", { "x-intentic-run-grant": grant, "x-intentic-conversation": "conv-a" })).status).toBe(403);
});

// `devices exec` writes for the computer's own shell and keeps its mirror in the folders it allows (bin/devices-exec.mjs).
test("a computer's facts reach an agent's shell by the same rule, only the part a command writes for, and only while it is connected", async () => {
    const facts = {
        os: "Microsoft Windows 11 Home",
        arch: "x64",
        shell: "powershell",
        home: "C:\\Users\\me",
        roots: ["C:\\Users\\me"],
        wslDistros: ["archlinux"],
        links: { total: 3, unreachable: 1 },
        features: ["file-copy"],
    };
    let connected = true;
    // SAFETY: the facts route reads only the door's rule and the hub's state and online answers.
    const door = { ...services(), hostHub: { state: () => ({ online: connected, facts }), online: () => connected }, deviceTunnels: {} } as unknown as DeviceDoorServices;
    const app = new Hono<AppEnv>();
    // No call reaches a computer here, so the gate is never asked.
    const gate = async () => {
        throw new Error("the facts route asks no gate");
    };
    app.get("/devices/:name/facts", createDeviceDoorRoutes(door, gate).facts);
    const asked = async (device: string): Promise<{ status: number; body: unknown }> => {
        const response = await app.request(`/devices/${device}/facts`, { headers: provenTurnHeaders("conv-a") });
        return { status: response.status, body: await response.json() };
    };
    expect(await asked("rog")).toEqual({
        status: 200,
        body: { device: "rog", os: "Microsoft Windows 11 Home", arch: "x64", shell: "powershell", home: "C:\\Users\\me", roots: ["C:\\Users\\me"], wslDistros: ["archlinux"] },
    });
    expect((await asked("omen")).status).toBe(403);
    connected = false;
    expect(await asked("rog")).toEqual({ status: 409, body: { error: expect.stringContaining("not connected right now") } });
});

// (2026-12-02) A program the `devices` command starts on one of the owner's computers (`devices run`, `devices exec`)
// meets the same gate as an agent's own app_start: the judge, the owner's guardrails for that computer and the floor
// under them. It once went straight to the device, so a home-folder wipe started as an app ran under every posture.
describe("a program the devices command starts", () => {
    const MACHINE = "rog";
    const CONVERSATION = "conv-door";

    const fleet = memoryFleet();
    const cards = parkedCards(fleet.conversations);
    const guardrails = createGuardrailsService({ store: memoryGuardrails() });
    const setGuardrails = async (document: Partial<Guardrails>): Promise<void> => {
        await guardrails.update(() => GuardrailsSchema.parse(document));
    };

    // What reached the computer: every app_start the door forwarded, with its arguments.
    const started: { readonly id: string; readonly arguments: unknown }[] = [];
    const ForwardedSchema = z.object({ params: z.object({ name: z.literal("app_start"), arguments: z.unknown() }) });
    const AnswerSchema = z.object({ error: z.string().optional() }).loose();

    const gated = unstubbed<Services>("services", {
        conversations: fleet.conversations,
        turnMounts: unstubbed<Services["turnMounts"]>("turnMounts", { reaches: (conversationId, target) => conversationId === CONVERSATION && target.id === MACHINE }),
        runGrants: createRunGrants(),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", {
            mcp: async (id: string, message: unknown) => {
                started.push({ id, arguments: ForwardedSchema.parse(message).params.arguments });
                return { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Opened it." }] } };
            },
        }),
        config: unstubbed<Services["config"]>("config", { sandbox: unstubbed<Services["config"]["sandbox"]>("sandbox", { name: "intentic-sandbox-work" }) }),
        hosts: unstubbed<Services["hosts"]>("hosts", { cardFor: (id: string) => id }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [{ id: MACHINE, kind: "device", config: DeviceConfigSchema.parse({ platform: "windows", destructive: "on" }) }],
        }),
        cards,
        events: createDomainEvents(() => {}),
        guardrails,
        safetyPolicy: unstubbed<Services["safetyPolicy"]>("safetyPolicy", { text: async () => DEFAULT_SAFETY_POLICY }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        safetyLog: unstubbed<Services["safetyLog"]>("safetyLog", { record: async () => {}, answered: async () => {} }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
    });

    const guards: HostGuardDeps = {
        cards: cardDeps(gated),
        held: createHeldCards(async () => {}),
        queue: unqueued,
        turnRun: (conversationId) => turnRunOf(fleet.conversations, conversationId),
        working: () => [],
        resumeAfterRestart: async () => {
            throw new Error("an app start is not a restart");
        },
        // Where the owner's guardrails turn the judge on (Secure), it has no objection: what asks is the device's delete rule.
        judge: async () => ({ decision: "allow", sentence: "Only clears a build folder." }),
    };

    const routes = new Hono<AppEnv>();
    routes.post("/devices/:name/apps", createDeviceDoorRoutes(gated, hostCallGate(gated, guards)).start);

    // `devices run rog -- <program> <args…>` from the agent's shell, as the command posts it.
    const startApp = async (program: string, args?: readonly string[]) => {
        const response = await routes.request(`/devices/${MACHINE}/apps`, {
            method: "POST",
            headers: { ...provenTurnHeaders(CONVERSATION), "content-type": "application/json" },
            body: JSON.stringify({ program, ...opt("args", args) }),
        });
        return { status: response.status, body: AnswerSchema.parse(await response.json()) };
    };

    let endTurn = (): void => {};
    beforeEach(() => {
        started.length = 0;
        const held = new Promise<void>((resolve) => {
            endTurn = resolve;
        });
        startTurnRun(
            { conversations: fleet.conversations, events: createDomainEvents(() => {}) },
            async function* pump() {
                await held;
                yield { kind: "done" } as const;
            },
            { conversationId: CONVERSATION, prompt: "build it on rog" },
        );
        publishTurnTaint(CONVERSATION, NO_TAINT);
    });

    afterEach(async () => {
        endTurn();
        await turnRunOf(fleet.conversations, CONVERSATION)?.waitUntilFinished();
        clearTurnTaint(CONVERSATION);
    });

    const pendingCards = () =>
        turnRunOf(fleet.conversations, CONVERSATION)
            ?.rows.map((row) => row.permission)
            .filter((permission) => permission?.status === "pending") ?? [];

    // The card the gate raised on the turn, once it is up.
    const cardUp = async (): Promise<string> =>
        await waitFor(() => {
            const card = pendingCards()[0];
            if (card === undefined) {
                throw new Error("the gate raised no card on the turn");
            }
            return card.requestId;
        });

    test("under Comfort a home-folder wipe started as an app asks first, and the owner's no means it never reaches the computer", async () => {
        await setGuardrails({});
        const asked = startApp("sh", ["-c", "rm -rf ~"]);
        expect(cards.resolve({ kind: "permission", requestId: await cardUp(), decision: "deny" })).toBe("settled");

        expect(await asked).toEqual({ status: 409, body: { error: expect.stringContaining("The user declined this") } });
        expect(started).toEqual([]);
    });

    test("under Comfort an app start goes with no card, a delete the posture lets run included", async () => {
        await setGuardrails({});
        expect(await startApp("notepad")).toMatchObject({ status: 200 });
        expect(await startApp("powershell", ["-NoProfile", "-c", "Remove-Item -Recurse -Force $HOME\\old-builds"])).toMatchObject({ status: 200 });

        expect(pendingCards()).toEqual([]);
        expect(started).toEqual([
            { id: MACHINE, arguments: { program: "notepad" } },
            { id: MACHINE, arguments: { program: "powershell", args: ["-NoProfile", "-c", "Remove-Item -Recurse -Force $HOME\\old-builds"] } },
        ]);
    });

    test("under Secure the same delete asks first, and runs once the owner allows it", async () => {
        await setGuardrails({ posture: "secure" });
        const args = ["-NoProfile", "-c", "Remove-Item -Recurse -Force $HOME\\old-builds"];
        const asked = startApp("powershell", args);
        const requestId = await cardUp();
        expect(started).toEqual([]);
        expect(cards.resolve({ kind: "permission", requestId, decision: "once" })).toBe("settled");

        expect(await asked).toMatchObject({ status: 200 });
        expect(started).toEqual([{ id: MACHINE, arguments: { program: "powershell", args } }]);
    });
});
