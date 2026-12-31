import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import type { Need, NeedAsk, NeedTold } from "@intentic/sandbox-contract/schemas/needs";
import type { ToolStanding } from "../environment/environment.js";
import { guardrailsFake } from "../guardrails/guardrails.testing.js";
import { automationNeed } from "./kinds/automation-need.js";
import { environmentNeed } from "./kinds/environment-need.js";
import { instructionNeed } from "./kinds/instruction-need.js";
import type { NeedKindHandler, NeedKinds } from "./need-kinds.js";
import { createNeeds } from "./needs.js";
import { memoryNeedsStore } from "./needs-store.testing.js";
import { approvesUnasked, guardrailsNeedSeams, UNASKED } from "./unasked.js";
import { clearTurnTaint, createTurnTaint, publishTurnTaint } from "../guard/turn-taint.js";

// What an agent proposes (a tool for the image, an automation, a rule for an AGENTS.md) under the owner's guardrails:
// with `capabilities.proposals` allowed (Comfort) it is carried out as a person's Approve would be, without a card and
// recorded as the guardrails' yes; asked (Secure) it is the card it always was. Every other kind stays a person's.

const AUTOMATION: Automation = {
    id: "bun-1-4-3",
    enabled: true,
    trigger: { kind: "schedule", cron: "17 */6 * * *" },
    until: "first-fire",
    target: { kind: "conversation", conversationId: "here" },
    note: "Bun 1.4.3 is published",
    prompt: "Carry out the plan.",
};

const ASKS = {
    environment: { kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg" },
    automation: { kind: "automation", automation: AUTOMATION },
    instruction: { kind: "instruction", file: "AGENTS.md", text: "- Don't overdo tests." },
} as const satisfies Record<string, NeedAsk>;

// A kind no test here asks: raising one would be a bug in the table above.
const unasked: NeedKindHandler = {
    resolve: async () => ({ kind: "refused", code: "invalid", message: "not under test" }),
    check: async () => undefined,
    answer: async () => ({ refused: "not under test" }),
    nextTurn: () => false,
    key: () => "",
};

// What the kinds' fakes stand on: where the tool stands, the AGENTS.md's text, and what starting a rebuild answers.
interface World {
    standing: ToolStanding;
    agentsMd: string;
    rebuild: string | undefined;
}

// `live` wires the seams as the daemon does (needs-slice.ts), reading the turn's real taint; else nothing is tainted.
const harness = async (guardrails: Partial<Guardrails>, live = false) => {
    const done: string[] = [];
    const notified: Need[] = [];
    const woken: string[] = [];
    const org = { held: false, asked: [] as string[] };
    const world: World = { standing: "pending", agentsMd: "# Rules\n", rebuild: "The rebuild starts once no agent is mid-turn." };
    const service = await guardrailsFake(guardrails);
    const kinds: NeedKinds = {
        capability: unasked,
        secret: unasked,
        grant: unasked,
        release: unasked,
        environment: environmentNeed({
            propose: async (tool) => ({ file: `${tool}.Dockerfile` }),
            approve: async (tool) => {
                done.push(`approve ${tool}`);
                world.standing = "approved";
                return { hash: "overlay-1" };
            },
            reject: async () => undefined,
            standing: async () => world.standing,
            composedHash: async () => "overlay-1",
            rebuildUnasked: async (hash) => {
                done.push(`rebuild ${hash}`);
                return world.rebuild;
            },
            declareApp: async () => undefined,
            appDeclaration: async () => undefined,
            removeApp: async () => undefined,
            approvedBlock: async () => undefined,
            coverage: async () => ({ blocks: [] }),
            declaredNix: async () => [],
            retire: async () => undefined,
        }),
        automation: automationNeed({
            refuse: async () => undefined,
            save: async (automation, conversationId) => {
                done.push(`save ${automation.id} for ${conversationId}`);
            },
            stored: async () => undefined,
            visitorRoleHeld: async () => false,
            firstCheck: async () => undefined,
        }),
        instruction: instructionNeed({
            read: async () => world.agentsMd,
            write: async (file, text) => {
                done.push(`write ${file}`);
                world.agentsMd = text;
                return true;
            },
            folder: async () => true,
        }),
        "host-power": unasked,
        "wsl-memory": unasked,
        "phone-rules": unasked,
        claim: unasked,
        route: unasked,
        redirect: unasked,
        deploy: unasked,
        contact: unasked,
        "contact-pair": unasked,
        queued: unasked,
        asked: unasked,
    };
    let next = 0;
    const store = memoryNeedsStore();
    const needs = createNeeds({
        store,
        kinds,
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        raisingConversation: (named) => named,
        standingOf: () => undefined,
        isLive: () => false,
        draw: () => undefined,
        show: () => undefined,
        notify: (need) => notified.push(need),
        settled: () => undefined,
        steer: async () => false,
        wake: async (_conversationId, prompt): Promise<NeedTold> => {
            woken.push(prompt);
            return "turn";
        },
        continueWhenMet: async () => true,
        provideSecret: async () => ({ result: "", use: [] }),
        org: {
            holder: async (kind) => (kind === "environment" && org.held ? { org: "Acme", section: "environment" } : undefined),
            administers: async () => false,
            ask: async (need) => {
                org.asked.push(need.title);
                return undefined;
            },
            withdraw: async () => undefined,
            heard: async () => undefined,
        },
        onTurnEnded: () => () => undefined,
        ...(live ? guardrailsNeedSeams(() => service, async () => true) : { approvesUnasked: (need: Need) => approvesUnasked(service, need, false) }),
        pollMs: 60_000,
        newId: () => `need-${(next += 1)}`,
    });
    const ask = (kind: keyof typeof ASKS) => needs.ask({ raise: { ask: ASKS[kind], wait: 0 }, conversationId: "conv-1", signal: new AbortController().signal });
    return { needs, store, ask, done, notified, woken, world, service, org };
};

describe("proposals under the guardrails", () => {
    it("meets an automation and a rule on the asking call under Comfort, as a person's Approve would, and says whose yes it was", async () => {
        const { ask, store, done, notified, woken } = await harness({ posture: "comfort" });
        const automation = await ask("automation");
        expect(automation.state).toBe("met");
        expect(automation.message).toMatch(new RegExp(`^${UNASKED}: The automation bun-1-4-3 is saved and switched on\\.`));
        const rule = await ask("instruction");
        expect(rule.state).toBe("met");
        expect(rule.message).toContain(`${UNASKED}: The rule is in AGENTS.md now, committed on its own on the main line.`);
        expect(done).toEqual(["save bun-1-4-3 for conv-1", "write AGENTS.md"]);
        // On the board and in the record, met by the guardrails and told on the call: no card to push, no turn to wake.
        expect(await store.get("need-1")).toMatchObject({ status: "met", byGuardrails: true, told: "call", outcome: expect.stringMatching(new RegExp(`^${UNASKED}`)) });
        expect((await store.get("need-1"))?.answeredBy).toBeUndefined();
        expect(await store.get("need-2")).toMatchObject({ status: "met", byGuardrails: true });
        expect(notified).toEqual([]);
        expect(woken).toEqual([]);
    });

    it("approves a tool into the overlay under Comfort, starts its rebuild as `sandbox.restart` says, and wakes the conversation once it is built", async () => {
        const { ask, needs, store, done, notified, woken, world } = await harness({ posture: "comfort" });
        const tool = await ask("environment");
        expect(tool.state).toBe("open");
        expect(tool.message).toBe(
            `${UNASKED}: Add ffmpeg to the sandbox image (need need-1). The rebuild starts once no agent is mid-turn. The answer reaches this conversation by itself.`,
        );
        expect(done).toEqual(["approve ffmpeg", "rebuild overlay-1"]);
        expect(await store.get("need-1")).toMatchObject({ status: "working", byGuardrails: true, subject: { approvedHash: "overlay-1" } });
        expect(notified).toEqual([]);
        // The container rebuilt with it: met by the check, and the conversation continued as for any met need.
        world.standing = "built";
        await needs.recheck();
        expect(await store.get("need-1")).toMatchObject({ status: "met", byGuardrails: true, told: "turn" });
        expect(woken).toHaveLength(1);
        expect(woken[0]).toContain("Need met");
    });

    // An organisation holding the image has taken that yes from the owner, so from the owner's guardrails too. What its
    // admins are asked, and what their answers do, is org-asks.test.ts's.
    it("never approves what the sandbox's organisation holds, and puts it before its admins instead", async () => {
        const { ask, org, store, done, notified } = await harness({ posture: "comfort" });
        org.held = true;
        expect(await ask("environment")).toMatchObject({ state: "open", need: { org: "Acme" }, message: expect.stringContaining("Acme manages this part of the sandbox, so its admins were asked") });
        expect([done, notified, org.asked]).toEqual([[], [], ["Add ffmpeg to the sandbox image"]]);
        // Asked again while it waits: still the admins', and still one card.
        expect((await ask("environment")).state).toBe("open");
        expect([done, await store.all()]).toMatchObject([[], [{ status: "open", org: "Acme" }]]);
        expect((await ask("automation")).state).toBe("met");
    });

    it("refuses a person's yes to a card raised before the organisation took the section, and still takes their no", async () => {
        const { ask, needs, org, done } = await harness({ posture: "secure" });
        await ask("environment");
        org.held = true;
        await expect(needs.answer("need-1", { kind: "approve" }, { email: "ada@acme.dev" })).rejects.toMatchObject({
            code: "forbidden",
            message: "Acme manages this part of the sandbox, so one of its admins answers this",
        });
        expect(done).toEqual([]);
        expect(await needs.answer("need-1", { kind: "decline" }, { email: "ada@acme.dev" })).toMatchObject({ status: "declined" });
    });

    it("puts every proposal on its card under Secure, and changes nothing until a person answers", async () => {
        const { ask, store, done, notified } = await harness({ posture: "secure" });
        for (const kind of ["environment", "automation", "instruction"] as const) {
            expect((await ask(kind)).state).toBe("open");
        }
        expect(done).toEqual([]);
        expect((await store.all()).map((need) => need.status)).toEqual(["open", "open", "open"]);
        expect(notified).toHaveLength(3);
    });

    it("answers a proposal still on its card when the same ask comes again after the owner switched to Comfort", async () => {
        const { ask, service, store, done } = await harness({ posture: "secure" });
        expect((await ask("automation")).state).toBe("open");
        await service.update((current) => ({ ...current, posture: "comfort" }));
        expect((await ask("automation")).state).toBe("met");
        expect(done).toEqual(["save bun-1-4-3 for conv-1"]);
        expect(await store.all()).toHaveLength(1);
    });

    // (2026-12-02) Read live alone, the proposal a tainted turn left on its card was approved without one the moment the
    // same ask came again from a turn that took in nothing (a person's next message starts one).
    it("keeps a proposal a tainted turn asked for on its card when a clean turn asks for it again, through the daemon's own wiring", async () => {
        const { ask, store, done } = await harness({ posture: "comfort" }, true);
        const tainted = createTurnTaint();
        tainted.mark("a fetched page");
        publishTurnTaint("conv-1", tainted);
        try {
            expect((await ask("automation")).state).toBe("open");
            expect(await store.get("need-1")).toMatchObject({ status: "open", outside: "a fetched page" });
            publishTurnTaint("conv-1", createTurnTaint());
            expect((await ask("automation")).state).toBe("open");
            // A clean turn's own proposal is still answered at once: only what the tainted one asked for waits.
            expect((await ask("instruction")).state).toBe("met");
            expect(done).toEqual(["write AGENTS.md"]);
            expect(await store.get("need-1")).toMatchObject({ status: "open", outside: "a fetched page" });
        } finally {
            clearTurnTaint("conv-1");
        }
    });

    it("stamps a proposal still on its card when a tainted turn asks for it again, so no later clean ask approves it", async () => {
        const { ask, store, service, done } = await harness({ posture: "secure" }, true);
        publishTurnTaint("conv-1", createTurnTaint());
        try {
            expect((await ask("automation")).state).toBe("open");
            expect((await store.get("need-1"))?.outside).toBeUndefined();
            const tainted = createTurnTaint();
            tainted.mark("webchat");
            publishTurnTaint("conv-1", tainted);
            await service.update((current) => ({ ...current, posture: "comfort" }));
            expect((await ask("automation")).state).toBe("open");
            publishTurnTaint("conv-1", createTurnTaint());
            expect((await ask("automation")).state).toBe("open");
            expect(done).toEqual([]);
            expect(await store.get("need-1")).toMatchObject({ status: "open", outside: "webchat" });
        } finally {
            clearTurnTaint("conv-1");
        }
    });

    it("answers what a kind calls routine under `sandbox.manage`, for a conversation everyone of which runs the sandbox", async () => {
        const removal = { subject: { kind: "capability", entry: "komodo", name: "Komodo", mode: "remove", instance: "ops" }, conversationId: "conv-1" } as Need;
        const comfort = await guardrailsFake({ posture: "comfort" });
        const secure = await guardrailsFake({ posture: "secure" });
        const answers = (service: typeof comfort, operates: boolean, routine = true, need = removal) =>
            guardrailsNeedSeams(() => service, async () => operates).approvesUnasked(need, routine);
        expect(await answers(comfort, true)).toBe(true);
        expect(await answers(comfort, false)).toBe(false);
        expect(await answers(comfort, true, false)).toBe(false);
        expect(await answers(comfort, true, true, { ...removal, outside: "webchat" })).toBe(false);
        expect(await answers(secure, true)).toBe(false);
    });

    it("never answers any other kind of need", async () => {
        const comfort = await guardrailsFake({ posture: "comfort" });
        expect(approvesUnasked(comfort, { subject: { kind: "secret", name: "OPENAI_API_KEY" } }, false)).toBe(false);
        expect(approvesUnasked(comfort, { subject: { kind: "environment", tool: "ffmpeg", steps: "RUN true" } }, false)).toBe(true);
    });
});
