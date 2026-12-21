import { type Need, NeedSchema, type NeedsFile, type NeedTold, type QueuedGate } from "@intentic/sandbox-contract/schemas/needs";
import { pino } from "pino";
import { turnCloser } from "../../agent/run/placement/turn-close.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { queuedNeed, type QueuedNeedDeps, queuedNeedsOver } from "../../needs/queued/queued-need.js";
import type { Answerer, NeedKindHandler, NeedKinds } from "../../needs/need-kinds.js";
import { type NeedsFileAccess, needsStoreOver } from "../../needs/needs-store.js";
import { createNeeds, type Needs } from "../../needs/needs.js";
import { opt } from "../../opt.js";
import type { HeldCards } from "../held-cards.js";
import type { QueueDeps, QueuedLogLine } from "./queued-asks.js";

/* A gate's queue over real needs (guard/queue/queued-asks.ts, needs/queued/queued-need.ts), for the tests of the four
   gates that queue. The needs are kept as the text of a file, so `restart` reads them back as a restarted daemon would;
   the owner answers through the needs, as the answer route has them; the wakes a yes or a noted no sends are kept.
   Continuing a conversation on a met need is off, so a wake seen here is the queued kind's own. `queuedGateCases` is
   what every gate's queue must do, run against the gate a test file wires to `queue`. */

const QUEUE_OWNER = "owner@corp.com";

// Every other kind: never raised here.
const inert: NeedKindHandler = {
    resolve: async () => ({ kind: "refused", code: "invalid", message: "not raised in these tests" }),
    check: async () => undefined,
    answer: async () => ({ refused: "not raised in these tests" }),
    nextTurn: () => false,
    key: (subject) => JSON.stringify(subject),
};

export interface QueuedNeedsHarness {
    // What a gate's `hold.queue` is wired to.
    readonly queue: QueueDeps;
    // Whether the conversation's standing yes answers ("Allow everything in this conversation").
    standing: boolean;
    // Whether a turn runs on the conversation, so a bare no reaches it.
    live: boolean;
    // Whether a wake goes nowhere, as when the daemon goes down between the owner's answer and its wake.
    deaf: boolean;
    readonly woken: { readonly conversationId: string; readonly prompt: string }[];
    readonly steered: { readonly conversationId: string; readonly prompt: string }[];
    readonly logged: { readonly fields: QueuedLogLine; readonly message: string }[];
    // Every queued need, newest first.
    readonly all: () => Promise<readonly Need[]>;
    readonly needs: () => Needs;
    // `approvalId`: a payment's yes as the editor sends it, with the owner's approval of it on the platform.
    readonly approve: (id: string, by?: Answerer, approvalId?: string) => Promise<Need>;
    readonly decline: (id: string, note?: string, by?: Answerer) => Promise<Need>;
    // The needs built again over the same file, as a daemon restart builds them.
    readonly restart: () => void;
    // A restart and its boot pass (needs.ts `start`), with its stop.
    readonly boot: () => () => void;
    // A fresh file and nothing heard: for a suite's beforeEach.
    readonly reset: () => void;
}

const OWNER_ANSWERS: Answerer = { email: QUEUE_OWNER, maintainer: true };

/** A queue for a suite where nothing is queued: nothing stands for any call, and raising a need fails the test. */
export const unqueued: QueueDeps = {
    needs: () => ({
        find: async () => undefined,
        raise: async () => {
            throw new Error("nothing is queued for the owner in these tests");
        },
        spend: async () => false,
        close: async (need) => need,
        note: () => undefined,
    }),
    standing: async () => false,
    log: () => undefined,
};

// The needs file as text, read back one record at a time as the daemon's is (needs-store.ts `needsDocument`): one that no
// longer parses is dropped, so what a restart reads is only what was written and parses. Read and written in one step,
// so two updates never interleave.
const textNeedsFile = (): NeedsFileAccess => {
    let records = new Map<string, string>();
    const parsed = (): NeedsFile =>
        Object.fromEntries(
            [...records].flatMap(([id, text]) => {
                const need = NeedSchema.safeParse(JSON.parse(text));
                return need.success ? [[id, need.data] as const] : [];
            }),
        );
    return {
        read: async () => parsed(),
        update: async (change) => {
            records = new Map(Object.entries(change(parsed())).map(([id, need]) => [id, JSON.stringify(need)]));
        },
    };
};

/** The harness; `answered` is what the owner's answer leaves in the gate's own records, as needs-slice.ts wires it. */
export const queuedNeedsHarness = (options: { readonly answered?: QueuedNeedDeps["answered"]; readonly ownerEmail?: string } = {}): QueuedNeedsHarness => {
    let file = textNeedsFile();
    const woken: QueuedNeedsHarness["woken"] = [];
    const steered: QueuedNeedsHarness["steered"] = [];
    const logged: QueuedNeedsHarness["logged"] = [];
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
    let next = 0;
    const build = (harness: Pick<QueuedNeedsHarness, "live" | "deaf">) => {
        const store = needsStoreOver(file);
        const queued = queuedNeed({ answered: options.answered ?? (async () => undefined), ownerEmail: async () => options.ownerEmail ?? QUEUE_OWNER, logger: quiet });
        const kinds: NeedKinds = {
            capability: inert,
            secret: inert,
            grant: inert,
            release: inert,
            environment: inert,
            automation: inert,
            instruction: inert,
            "host-power": inert,
            "wsl-memory": inert,
            claim: inert,
            route: inert,
            redirect: inert,
            deploy: inert,
            contact: inert,
            queued,
        };
        const needs = createNeeds({
            store,
            kinds,
            logger: quiet,
            raisingConversation: (named) => named,
            standingOf: () => undefined,
            isLive: () => harness.live,
            draw: () => undefined,
            show: () => undefined,
            notify: () => undefined,
            withdrawNotification: () => undefined,
            steer: async (conversationId, prompt) => {
                if (!harness.live) {
                    return false;
                }
                steered.push({ conversationId, prompt });
                return true;
            },
            wake: async (conversationId, prompt): Promise<NeedTold | undefined> => {
                if (harness.deaf) {
                    return undefined;
                }
                woken.push({ conversationId, prompt });
                return "queued";
            },
            continueWhenMet: async () => false,
            provideSecret: async () => {
                throw new Error("no secret is provided in these tests");
            },
            onTurnEnded: () => () => undefined,
            newId: () => `need-q${(next += 1)}`,
        });
        return { store, needs, queued: queuedNeedsOver(store, needs) };
    };
    const harness: QueuedNeedsHarness = {
        standing: false,
        live: false,
        deaf: false,
        woken,
        steered,
        logged,
        queue: {
            needs: () => built.queued,
            standing: async () => harness.standing,
            log: (fields, message) => void logged.push({ fields, message }),
        },
        all: async () => (await built.store.all()).filter((need) => need.subject.kind === "queued"),
        needs: () => built.needs,
        approve: (id, by = OWNER_ANSWERS, approvalId) => built.needs.answer(id, { kind: "approve", ...opt("approvalId", approvalId) }, by),
        decline: (id, note, by = OWNER_ANSWERS) => built.needs.answer(id, { kind: "decline", ...opt("note", note) }, by),
        restart: () => {
            built = build(harness);
        },
        boot: () => {
            built = build(harness);
            return built.needs.start();
        },
        reset: () => {
            file = textNeedsFile();
            woken.length = 0;
            steered.length = 0;
            logged.length = 0;
            harness.standing = false;
            harness.live = false;
            harness.deaf = false;
            built = build(harness);
        },
    };
    let built = build(harness);
    return harness;
};

// Whether the turn's close (agent/run/placement/turn-close.ts) finishes at once, holding for no card of `heldCards`.
const closesAtOnce = async (heldCards: Pick<HeldCards, "hold">, conversationId: string): Promise<boolean> => {
    const { conversations } = memoryFleet();
    const close = turnCloser({ conversations, heldCards, scanPorts: async () => [], logger: pino({ level: "silent" }) }, conversationId, undefined);
    const late = new Promise<"held">((resolve) => setTimeout(() => resolve("held"), 200));
    return (await Promise.race([close.armWakes().then(() => "closed" as const), late])) === "closed";
};

export interface QueuedGateCase<Answer> {
    readonly gate: QueuedGate;
    readonly harness: QueuedNeedsHarness;
    readonly conversationId: string;
    // Where the gate holds a card a call stopped waiting on: what the turn's close holds for.
    readonly heldCards: Pick<HeldCards, "hold" | "open">;
    // Makes the exact call the owner's guardrails queue, in its live turn.
    readonly call: () => Promise<Answer>;
    // Whether the call went through, and what it said where it did not.
    readonly ran: (answer: Answer) => boolean;
    readonly said: (answer: Answer) => string;
    // Whether a conversation's standing yes reaches the call: not a payment's, which only the owner answers.
    readonly standingRuns: boolean;
}

/** What every gate's queue does, as tests against the gate the case wires. Call it inside the gate's own describe. */
export const queuedGateCases = <Answer>(gate: QueuedGateCase<Answer>): void => {
    const h = gate.harness;
    const onlyNeed = async (): Promise<Need> => {
        const needs = await h.all();
        expect(needs).toHaveLength(1);
        const [need] = needs;
        if (need === undefined) {
            throw new Error("no queued need was raised");
        }
        return need;
    };

    it("answers at once that the call waits for the owner as a need, and raises exactly one", async () => {
        const answer = await gate.call();
        expect(gate.ran(answer)).toBe(false);
        const need = await onlyNeed();
        expect(need).toMatchObject({ conversationId: gate.conversationId, status: "open", subject: { kind: "queued", call: { gate: gate.gate } } });
        expect(gate.said(answer)).toContain("Queued for the owner: ");
        expect(gate.said(answer)).toContain(`It waits for them as a need (${need.id}) with no time limit, and this turn may end while it does`);
        expect(h.logged.at(-1)).toMatchObject({ fields: { need: need.id, gate: gate.gate, queued: true }, message: "need: a call the guardrails queued waits for the owner" });
    });

    it("leaves the turn's close nothing to hold for", async () => {
        await gate.call();
        expect(gate.heldCards.open(gate.conversationId)).toEqual([]);
        expect(await closesAtOnce(gate.heldCards, gate.conversationId)).toBe(true);
    });

    it("the same call again answers queued again and raises no second need", async () => {
        const first = await gate.call();
        const again = await gate.call();
        expect(gate.ran(again)).toBe(false);
        expect(gate.said(again)).toBe(gate.said(first));
        await onlyNeed();
    });

    it("the owner's yes wakes the conversation, though continuing on a met need is off, and the same call then runs exactly once", async () => {
        await gate.call();
        const need = await onlyNeed();
        expect(await h.approve(need.id)).toMatchObject({ status: "met", answeredBy: QUEUE_OWNER });
        expect(h.woken).toEqual([{ conversationId: gate.conversationId, prompt: expect.stringContaining("which the owner's guardrails had queued for them") }]);
        expect(h.woken[0]?.prompt).toContain("The yes is kept for that exact call and used once");
        expect(gate.ran(await gate.call())).toBe(true);
        expect(await onlyNeed()).toMatchObject({ status: "met", subject: { usedAt: expect.any(Number) } });
        // Spent: the same call after that is decided afresh, and queued again on a need of its own.
        expect(gate.ran(await gate.call())).toBe(false);
        expect(await h.all()).toHaveLength(2);
    });

    it("a no with a note refuses the same call with the note, and wakes the conversation with it", async () => {
        await gate.call();
        const need = await onlyNeed();
        await h.decline(need.id, "not tonight");
        expect(h.woken).toEqual([{ conversationId: gate.conversationId, prompt: expect.stringContaining("Their note: not tonight") }]);
        const again = await gate.call();
        expect(gate.ran(again)).toBe(false);
        expect(gate.said(again)).toContain("declined");
        expect(gate.said(again)).toContain("Their note: not tonight");
        await onlyNeed();
    });

    it("a bare no wakes nobody, and the same call is refused", async () => {
        await gate.call();
        await h.decline((await onlyNeed()).id);
        expect(h.woken).toEqual([]);
        const again = await gate.call();
        expect(gate.ran(again)).toBe(false);
        expect(gate.said(again)).toContain("declined");
    });

    it(gate.standingRuns ? "a standing yes in the conversation runs it with no need" : "a standing yes in the conversation does not reach it: it is queued for the owner", async () => {
        h.standing = true;
        const answer = await gate.call();
        expect(gate.ran(answer)).toBe(gate.standingRuns);
        expect(await h.all()).toHaveLength(gate.standingRuns ? 0 : 1);
    });

    if (gate.standingRuns) {
        it("a standing yes given while its need waits runs the same call and withdraws the need, so no later yes runs it again", async () => {
            await gate.call();
            const need = await onlyNeed();
            h.standing = true;
            expect(gate.ran(await gate.call())).toBe(true);
            expect(await onlyNeed()).toMatchObject({ status: "cancelled", outcome: expect.stringContaining("standing yes") });
            await expect(h.approve(need.id)).rejects.toThrow(/already cancelled/);
            expect(h.woken).toEqual([]);
        });
    }

    it("a restart between the owner's yes and the repeat: the need read back lets the same call run once", async () => {
        await gate.call();
        await h.approve((await onlyNeed()).id);
        h.restart();
        expect(gate.ran(await gate.call())).toBe(true);
        h.restart();
        expect(gate.ran(await gate.call())).toBe(false);
    });

    it("a person without the maintainer floor cannot answer it", async () => {
        await gate.call();
        const need = await onlyNeed();
        await expect(h.approve(need.id, { email: "panel@corp.com" })).rejects.toThrow(/Only the owner/);
        expect((await onlyNeed()).status).toBe("open");
    });
};
