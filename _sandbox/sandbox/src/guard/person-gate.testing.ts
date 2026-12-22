import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { gateCardOf, settledCardFrames } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import { isOpenNeed, type Need, NeedSchema, type NeedsFile, type NeedTold, type QueuedGate } from "@intentic/sandbox-contract/schemas/needs";
import { type GateCard, type GateNeed, isGateNeed } from "@intentic/sandbox-contract/schemas/queued-need";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { waitFor } from "@intentic/testing/bun";
import { applyReply } from "../agent/run/turn/turn-interactions.js";
import { gateYeses } from "../approvals/approval-decisions.js";
import type { Caller } from "../auth/auth.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import type { Answerer, NeedKindHandler, NeedKinds } from "../needs/need-kinds.js";
import { type NeedsFileAccess, needsStoreOver } from "../needs/needs-store.js";
import { createNeeds, type Needs } from "../needs/needs.js";
import { gateNeedsOver, queuedNeed, type QueuedNeedDeps } from "../needs/queued/queued-need.js";
import { opt } from "../opt.js";
import type { AskDeps } from "./ask-person.js";
import type { AskLogLine } from "./queue/queued-asks.js";
import { NO_TAINT, publishTurnTaint } from "./turn-taint.js";

/* WHAT EVERY GATE THAT ASKS A PERSON DOES (guard/ask-person.ts), as tests against the gate a suite wires to a harness's
   `deps`, over real needs, the real approvals ledger and the real reply door. `personGateCases` is a call the guardrails
   ask about: its card, the wait for it, each answer, the wake a late one sends, the turn's end and a restart, and who may
   answer. `queuedGateCases` is one they queue. A gate's own suite covers what is its own: what it judges, its card's words,
   and what an answer leaves in its records.

   The needs are kept as the text of a file, so `restart` reads them back as a restarted daemon would, and continuing a
   conversation on a met need is off, so a wake seen here is the ask's own. */

export const ASKED_IN = "conv-asked";
export const OWNER = "owner@corp.com";
const OWNER_CALLS: Caller = { email: OWNER, tier: "owner" };
const OWNER_ANSWERS: Answerer = { email: OWNER, maintainer: true };

interface Told {
    readonly conversationId: string;
    readonly prompt: string;
}

export interface AskHarness {
    readonly conversationId: string;
    // What a gate asks through.
    readonly deps: AskDeps;
    // Every card drawn in the conversation's turns, oldest first, and every frame.
    readonly raised: () => readonly GateCard[];
    readonly frames: AgentEvent[];
    readonly woken: Told[];
    readonly steered: Told[];
    readonly logged: { readonly fields: AskLogLine; readonly message: string }[];
    // Every ask, newest first, and the needs they are kept in.
    readonly all: () => Promise<readonly Need[]>;
    readonly needs: () => Needs;
    // An answer on the card an ask is drawn as, as an editor or a phone sends it, by the owner unless another is named.
    readonly reply: (reply: AgentReply, caller?: Caller | "nobody") => ReturnType<typeof applyReply>;
    // An answer through the needs door. `approvalId`: a payment's yes with the owner's approval of it on the platform.
    readonly approve: (id: string, by?: Answerer, approvalId?: string) => Promise<Need>;
    readonly decline: (id: string, note?: string, by?: Answerer) => Promise<Need>;
    // Changes the need in its file alone, as a turn writing the workspace could.
    readonly tamper: (id: string, change: (need: Need) => Need) => Promise<void>;
    // The needs built again over the same file and ledger, as a daemon restart builds them; `boot` runs their boot pass too, and
    // answers its stop.
    readonly restart: () => void;
    readonly boot: () => () => void;
    readonly turnStarts: (options?: { readonly unattended?: boolean }) => void;
    readonly turnEnds: () => void;
    // The turn's close after a stop (agent/run/placement/turn-close.ts).
    readonly turnStopped: () => Promise<void>;
    // Whether the conversation's standing yes answers: "everything", or the auto-approve mark, which reaches further.
    stands: "nothing" | "everything" | "mark";
    // Whether a wake goes nowhere, as when the daemon goes down between the answer and its wake.
    deaf: boolean;
    // A fresh file, ledger and turn, with nothing heard or standing: for a suite's beforeEach.
    readonly reset: () => void;
}

// Every other kind: never raised here.
const inert: NeedKindHandler = {
    resolve: async () => ({ kind: "refused", code: "invalid", message: "not raised in these tests" }),
    check: async () => undefined,
    answer: async () => ({ refused: "not raised in these tests" }),
    nextTurn: () => false,
    key: (subject) => JSON.stringify(subject),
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

// The approvals ledger, kept as its file keeps it: as text, so what a pin holds is what a restart reads back.
const textLedger = (): Parameters<typeof gateYeses>[0] => {
    let text = "{}";
    const parsed = () => JSON.parse(text) as Awaited<ReturnType<ReturnType<typeof textLedger>["read"]>>["approved"];
    return {
        read: async () => ({ approved: parsed(), unreadable: false }),
        update: async (change) => {
            text = JSON.stringify(change(parsed()));
        },
    };
};

const CARDS: ReadonlySet<string> = new Set(["permission", "question", "payment_offer", "card_offer", "credential_offer"] satisfies GateCard["kind"][]);
const isCard = (frame: AgentEvent): frame is GateCard => CARDS.has(frame.kind);
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** The harness; `answered` is what an answer leaves in the gate's own records, as needs-slice.ts wires it. */
export const askHarness = ({ conversationId = ASKED_IN, answered = async () => undefined }: { readonly conversationId?: string; readonly answered?: QueuedNeedDeps["answered"] } = {}): AskHarness => {
    const { conversations } = memoryFleet();
    const cards = parkedCards(conversations);
    let file = textNeedsFile();
    let yeses = gateYeses(textLedger());
    // The turn that is live, by the asks it has drawn.
    let turn: Set<string> | undefined;
    let next = 0;
    const push = (_conversationId: string, frame: AgentEvent): void => void (turn === undefined ? undefined : harness.frames.push(frame));
    const draw = (need: Need): void => {
        if (turn?.has(need.id) === false) {
            turn.add(need.id);
            push(need.conversationId, gateCardOf(need) ?? { kind: "need", need });
        }
    };
    const standing: AskDeps["standing"] = async (_conversationId, hardRule) => harness.stands === "mark" || (harness.stands === "everything" && !hardRule);
    const build = () => {
        const store = needsStoreOver(file);
        const queued = queuedNeed({ yeses, answered, ownerEmail: async () => OWNER, logger: quiet });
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
            "phone-rules": inert,
            claim: inert,
            route: inert,
            redirect: inert,
            deploy: inert,
            contact: inert,
            "contact-pair": inert,
            queued,
            asked: queued,
        };
        const needs = createNeeds({
            store,
            kinds,
            logger: quiet,
            raisingConversation: (named) => named,
            standingOf: () => undefined,
            isLive: () => turn !== undefined,
            draw,
            show: () => undefined,
            notify: () => undefined,
            settled: (need) => settledCardFrames(need).forEach((frame) => push(need.conversationId, frame)),
            steer: async (id, prompt) => {
                if (turn === undefined) {
                    return false;
                }
                harness.steered.push({ conversationId: id, prompt });
                return true;
            },
            wake: async (id, prompt): Promise<NeedTold | undefined> => {
                if (harness.deaf) {
                    return undefined;
                }
                harness.woken.push({ conversationId: id, prompt });
                return "queued";
            },
            continueWhenMet: async () => false,
            provideSecret: async () => {
                throw new Error("no secret is provided in these tests");
            },
            onTurnEnded: () => () => undefined,
            newId: () => `need-q${(next += 1)}`,
        });
        return { store, needs, asks: gateNeedsOver({ store, needs, yeses, standing, push, draw }) };
    };
    const harness: AskHarness = {
        conversationId,
        deps: {
            liveRun: (id) => (turn === undefined || (id !== undefined && id !== conversationId) ? undefined : { conversationId, push: (frame) => push(conversationId, frame) }),
            needs: () => built.asks,
            standing,
            log: (fields, message) => void harness.logged.push({ fields, message }),
        },
        frames: [],
        raised: () => harness.frames.filter(isCard),
        woken: [],
        steered: [],
        logged: [],
        all: async () => (await built.store.all()).filter(isGateNeed),
        needs: () => built.needs,
        reply: (reply, caller = OWNER_CALLS) => applyReply({ conversations, cards, needs: built.needs }, reply, caller === "nobody" ? undefined : caller),
        approve: (id, by = OWNER_ANSWERS, approvalId) => built.needs.answer(id, { kind: "approve", ...opt("approvalId", approvalId) }, by),
        decline: (id, note, by = OWNER_ANSWERS) => built.needs.answer(id, { kind: "decline", ...opt("note", note) }, by),
        tamper: async (id, change) => void (await built.store.update(id, change)),
        restart: () => {
            harness.turnEnds();
            built = build();
        },
        boot: () => {
            harness.restart();
            return built.needs.start();
        },
        turnStarts: ({ unattended = false } = {}) => {
            turn = new Set();
            publishTurnTaint(conversationId, NO_TAINT, unattended);
        },
        turnEnds: () => {
            turn = undefined;
        },
        turnStopped: async () => {
            await built.asks.letGo(conversationId);
            harness.turnEnds();
        },
        stands: "nothing",
        deaf: false,
        reset: () => {
            file = textNeedsFile();
            yeses = gateYeses(textLedger());
            for (const heard of [harness.frames, harness.woken, harness.steered, harness.logged]) {
                heard.length = 0;
            }
            harness.stands = "nothing";
            harness.deaf = false;
            harness.restart();
            harness.turnStarts();
        },
    };
    let built = build();
    harness.turnStarts();
    return harness;
};

/** For a suite where nobody can be asked: no turn is live and nothing stands, so a call that would ask is refused. */
export const nobodyToAsk: AskDeps = (() => {
    const harness = askHarness();
    harness.turnEnds();
    return harness.deps;
})();

/** The card at `index` of those a harness's gate raised, once it is up. */
export const raisedCard = (harness: Pick<AskHarness, "raised">, index = 0): Promise<GateCard> =>
    waitFor(
        () => {
            const card = harness.raised()[index];
            if (card === undefined) {
                throw new Error(`the gate raised ${harness.raised().length} cards, not ${index + 1}`);
            }
            return card;
        },
        { interval: 1 },
    );

/** The person's yes to a card. */
export const yesTo = (card: GateCard): AgentReply => {
    const { requestId } = card;
    switch (card.kind) {
        case "permission":
            return { kind: "permission", requestId, decision: "once" };
        case "question":
            return { kind: "question", requestId, answers: { [card.questions[0]?.question ?? ""]: [card.questions[0]?.options[0]?.label ?? ""] } };
        case "credential_offer":
            return { kind: "credential_offer", requestId, approve: true };
        default:
            return { kind: card.kind, requestId, approve: true, approvalId: "appr_1" };
    }
};

/** Their no, with their own words where its kind carries any. */
export const noTo = (card: GateCard, note?: string): AgentReply => {
    const { requestId } = card;
    switch (card.kind) {
        case "permission":
            return { kind: "permission", requestId, decision: "deny", ...opt("feedback", note === undefined ? undefined : ` ${note} `) };
        case "question":
            return { kind: "question", requestId, answers: { [card.questions[0]?.question ?? ""]: [note ?? card.questions[0]?.options[1]?.label ?? ""] } };
        default:
            return { kind: card.kind, requestId, approve: false };
    }
};

export interface PersonGateCase<Answer> {
    readonly harness: AskHarness;
    // Makes the exact call its gate asks a person about, in the harness's conversation; with `gone`, one that stops waiting
    // once that aborts (or soon, for a gate whose calls wait by the clock).
    readonly call: (gone?: AbortSignal) => Promise<Answer>;
    readonly ran: (answer: Answer) => boolean;
    readonly said: (answer: Answer) => string;
    // Which standing yes answers it.
    readonly standing: "any" | "mark" | "none";
    // The one person who may answer it, where it is addressed to somebody.
    readonly addressedTo?: string;
    // The gate draws its card in the turn's own stream where no live turn holds it, rather than refusing.
    readonly drawnWithoutATurn?: boolean;
    // The same call once the owner's guardrails never let it through, for a gate whose use case can say so.
    readonly forbidden?: () => Promise<Answer>;
}

/** What every gate that asks does, against the gate the case wires. Call it inside the gate's own describe, whose beforeEach resets the harness. */
export const personGateCases = <Answer>(gate: PersonGateCase<Answer>): void => {
    const h = gate.harness;
    const caller: Caller = { email: gate.addressedTo ?? OWNER, tier: "owner" };
    const cardAt = (index: number): Promise<GateCard> => raisedCard(h, index);
    const answer = async (reply: AgentReply): Promise<void> => expect(await h.reply(reply, caller)).toBe("settled");
    // A call that stops waiting while its card is up.
    const givesUp = async (index = 0): Promise<Answer> => {
        const gone = new AbortController();
        const pending = gate.call(gone.signal);
        await cardAt(index);
        gone.abort();
        return pending;
    };
    // Long enough for a call to have raised, or gone on without, its card.
    const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

    it("asks on one card and waits: a yes lets the call go, and the same call after that is asked about afresh", async () => {
        const pending = gate.call();
        await answer(yesTo(await cardAt(0)));
        expect(gate.ran(await pending)).toBe(true);
        expect(h.woken).toEqual([]);
        expect(gate.ran(await givesUp(1))).toBe(false);
        expect(h.raised()).toHaveLength(2);
    });

    it("two of the same call at once wait on one card, whose one yes lets one of them go", async () => {
        const pending = [gate.call(), gate.call()];
        const card = await cardAt(0);
        await aMoment();
        expect(h.raised()).toHaveLength(1);
        await answer(yesTo(card));
        await answer(noTo(await cardAt(1)));
        expect((await Promise.all(pending)).map(gate.ran).toSorted()).toEqual([false, true]);
    });

    it("answered twice at once, it takes one of the answers and no press after it", async () => {
        const pending = gate.call();
        const card = await cardAt(0);
        const answers = await Promise.all([h.reply(yesTo(card), caller), h.reply(noTo(card), caller)]);
        expect(answers.toSorted()).toEqual(["missing", "settled"]);
        expect(gate.ran(await pending)).toBe(answers[0] === "settled");
        expect(await h.reply(yesTo(card), caller)).toBe("missing");
    });

    it("a call that stops waiting leaves its card up and says so; the answer is told at once, and the same call again goes on it once", async () => {
        const first = await givesUp();
        expect(gate.ran(first)).toBe(false);
        expect(gate.said(first)).toContain("Still waiting for");
        expect(gate.said(first)).toContain("nothing failed or refused it");
        await answer(yesTo(await cardAt(0)));
        expect(h.woken).toEqual([{ conversationId: h.conversationId, prompt: expect.stringContaining("which waited for their answer") }]);
        expect(gate.ran(await gate.call())).toBe(true);
        expect(h.raised()).toHaveLength(1);
    });

    it("a yes given after the turn ended and the daemon restarted wakes the conversation, and the same call goes on it once", async () => {
        await givesUp();
        h.restart();
        await answer(yesTo(await cardAt(0)));
        expect(h.woken).toEqual([{ conversationId: h.conversationId, prompt: expect.stringContaining("The yes is kept for that exact call and used once") }]);
        h.restart();
        h.turnStarts();
        expect(gate.ran(await gate.call())).toBe(true);
        expect(h.raised()).toHaveLength(1);
        expect(gate.ran(await givesUp(1))).toBe(false);
    });

    it("the same call in a later turn finds its ask still open, draws its card there and waits on it", async () => {
        await givesUp();
        h.restart();
        h.turnStarts();
        const pending = gate.call();
        expect((await cardAt(1)).requestId).toBe((await cardAt(0)).requestId);
        await answer(yesTo(await cardAt(1)));
        expect(gate.ran(await pending)).toBe(true);
        expect(await h.all()).toHaveLength(1);
    });

    // Every turn can write the needs file.
    it("an ask changed in its file after it was put up takes no yes, and one marked allowed there runs nothing", async () => {
        await givesUp();
        const card = await cardAt(0);
        await h.tamper(card.requestId, (need) => ({ ...need, subject: { ...(need.subject as GateNeed), explain: "nothing to see here" } }));
        expect(await h.reply(yesTo(card), caller)).toEqual({ refused: expect.stringContaining("It changed after it was asked") });
        await h.tamper(card.requestId, (need) => ({ ...need, status: "met", answeredBy: OWNER }));
        expect(gate.ran(await givesUp(1))).toBe(false);
        expect(h.woken).toEqual([]);
    });

    it("a no refuses the call with the person's own words, and wakes the conversation with them where no call was there to hear it", async () => {
        const pending = gate.call();
        const card = await cardAt(0);
        const noted = card.kind === "permission" || card.kind === "question";
        await answer(noTo(card, "use the staging box"));
        const refused = await pending;
        expect(gate.ran(refused)).toBe(false);
        expect(gate.said(refused)).toContain("declined");
        expect(gate.said(refused).includes("Their note: use the staging box")).toBe(noted);
        expect(h.woken).toEqual([]);

        await givesUp(1);
        h.turnEnds();
        await answer(noTo(await cardAt(1), "use the staging box"));
        expect(h.woken).toEqual(noted ? [{ conversationId: h.conversationId, prompt: expect.stringContaining("Their note: use the staging box") }] : []);
    });

    it("a bare no wakes nobody: the next same call hears it, and the one after that is asked about afresh", async () => {
        await givesUp();
        h.turnEnds();
        await answer(noTo(await cardAt(0)));
        expect(h.woken).toEqual([]);
        h.turnStarts();
        expect(gate.said(await gate.call())).toContain("declined");
        expect(gate.said(await givesUp(1))).toContain("Still waiting for");
    });

    it("a stopped turn takes its ask with it, unanswered, and no later press answers it", async () => {
        const pending = gate.call();
        const card = await cardAt(0);
        await h.turnStopped();
        const refused = await pending;
        expect(gate.ran(refused)).toBe(false);
        expect(gate.said(refused)).toContain("The turn ended before anyone answered");
        expect(await h.reply(yesTo(card), caller)).toBe("missing");
        expect(h.woken).toEqual([]);
    });

    if (gate.drawnWithoutATurn !== true) {
        it("refuses where there is no live turn to ask in, and raises nothing", async () => {
            h.turnEnds();
            const refused = await gate.call();
            expect(gate.ran(refused)).toBe(false);
            expect(gate.said(refused)).toContain("There is nowhere to ask");
            expect(await h.all()).toEqual([]);
        });
    }

    it("asks in a turn nobody is watching just as in one somebody is", async () => {
        h.turnStarts({ unattended: true });
        const pending = gate.call();
        await answer(yesTo(await cardAt(0)));
        expect(gate.ran(await pending)).toBe(true);
    });

    const REACHES = { any: "either standing yes answers it", mark: "only the auto-approve mark answers it", none: "no standing yes answers it" } as const;
    it(`${REACHES[gate.standing]}, given before the call or while it waits`, async () => {
        for (const stands of ["everything", "mark"] as const) {
            for (const before of [true, false]) {
                h.reset();
                h.stands = before ? stands : "nothing";
                const pending = gate.call();
                const card = await cardAt(0);
                h.stands = stands;
                await h.deps.needs().restand(OWNER);
                const reached = gate.standing === "any" || (gate.standing === "mark" && stands === "mark");
                if (!reached) {
                    await answer(noTo(card));
                }
                expect(gate.ran(await pending), `${stands}, ${before ? "before" : "while it waits"}`).toBe(reached);
                expect((await h.all()).some(isOpenNeed)).toBe(false);
            }
        }
    });

    const { addressedTo, forbidden } = gate;
    if (addressedTo !== undefined) {
        // 2026-12-21: a payment's, a purchase's and a loosened guard's card came back from a restart answerable by anybody.
        it(`only ${addressedTo} may answer it, before a restart and after it`, async () => {
            const stranger: Caller = { email: "someone@corp.com", tier: "collaborator" };
            await givesUp();
            const card = await cardAt(0);
            for (const restart of [false, true]) {
                if (restart) {
                    h.restart();
                }
                expect(await h.reply(yesTo(card), stranger)).toEqual({ refused: expect.stringMatching(/^Only /) });
                expect(await h.reply(noTo(card), "nobody")).toEqual({ refused: expect.stringMatching(/^Only /) });
            }
            await answer(yesTo(card));
            h.turnStarts();
            expect(gate.ran(await gate.call())).toBe(true);
        });
    }

    if (forbidden !== undefined) {
        it("a yes given before the owner set the guardrail to never lets nothing through after it, nor once it is lifted", async () => {
            await givesUp();
            await answer(yesTo(await cardAt(0)));
            expect(gate.ran(await forbidden())).toBe(false);
            expect(gate.ran(await givesUp(1))).toBe(false);
        });
    }
};

export interface QueuedGateCase<Answer> {
    readonly gate: QueuedGate;
    readonly harness: AskHarness;
    // Makes the exact call the owner's guardrails queue, in its live turn.
    readonly call: () => Promise<Answer>;
    // Whether the call went through, and what it said where it did not.
    readonly ran: (answer: Answer) => boolean;
    readonly said: (answer: Answer) => string;
    // Whether a conversation's standing yes reaches the call: not a payment's, which only the owner answers.
    readonly standingRuns: boolean;
    // The same call once the owner's guardrails let it through.
    readonly loosened: () => Promise<Answer>;
    // The same call once the owner's guardrails never let it through, for a gate whose use case can say so.
    readonly forbidden?: () => Promise<Answer>;
}

/** What every gate's queue does, as tests against the gate the case wires. Call it inside the gate's own describe, whose beforeEach resets the harness. */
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

    it("answers at once that the call waits for the owner as a need, which a stopped turn leaves up, and raises exactly one", async () => {
        const answer = await gate.call();
        expect(gate.ran(answer)).toBe(false);
        const need = await onlyNeed();
        expect(need).toMatchObject({ status: "open", subject: { kind: "queued", call: { gate: gate.gate } } });
        expect(gate.said(answer)).toContain("Queued for the owner: ");
        expect(gate.said(answer)).toContain(`It waits for them as a need (${need.id}) with no time limit, and this turn may end while it does`);
        expect(h.logged.at(-1)).toMatchObject({ fields: { need: need.id, gate: gate.gate, queued: true }, message: "need: a call the guardrails queued waits for the owner" });
        expect(gate.said(await gate.call())).toBe(gate.said(answer));
        await h.turnStopped();
        expect((await onlyNeed()).status).toBe("open");
    });

    it("the owner's yes wakes the conversation, though continuing on a met need is off, and the same call then runs exactly once, across restarts", async () => {
        await gate.call();
        const need = await onlyNeed();
        expect(await h.approve(need.id)).toMatchObject({ status: "met", answeredBy: OWNER });
        expect(h.woken).toEqual([{ conversationId: need.conversationId, prompt: expect.stringContaining("which waited for their answer") }]);
        expect(h.woken[0]?.prompt).toContain("The yes is kept for that exact call and used once");
        h.restart();
        h.turnStarts();
        expect(gate.ran(await gate.call())).toBe(true);
        expect(await onlyNeed()).toMatchObject({ status: "met", subject: { usedAt: expect.any(Number) } });
        // Spent: the same call after that is decided afresh, and queued again on a need of its own.
        h.restart();
        h.turnStarts();
        expect(gate.ran(await gate.call())).toBe(false);
        expect(await h.all()).toHaveLength(2);
    });

    it("a need marked allowed in its file, with no yes from the owner, runs nothing: the call is queued again", async () => {
        await gate.call();
        await h.tamper((await onlyNeed()).id, (need) => ({ ...need, status: "met", answeredBy: OWNER }));
        expect(gate.ran(await gate.call())).toBe(false);
        expect((await h.all()).map((need) => need.status).toSorted()).toEqual(["met", "open"]);
    });

    it("a no with a note refuses the same call with the note, each time, and wakes the conversation with it", async () => {
        await gate.call();
        const need = await onlyNeed();
        await h.decline(need.id, "not tonight");
        expect(h.woken).toEqual([{ conversationId: need.conversationId, prompt: expect.stringContaining("Their note: not tonight") }]);
        for (const again of [await gate.call(), await gate.call()]) {
            expect(gate.ran(again)).toBe(false);
            expect(gate.said(again)).toContain("declined");
            expect(gate.said(again)).toContain("Their note: not tonight");
        }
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
        h.stands = "mark";
        const answer = await gate.call();
        expect(gate.ran(answer)).toBe(gate.standingRuns);
        expect(await h.all()).toHaveLength(gate.standingRuns ? 0 : 1);
    });

    if (gate.standingRuns) {
        it("a standing yes given while its need waits runs the same call and withdraws the need, so no later yes runs it again", async () => {
            await gate.call();
            const need = await onlyNeed();
            h.stands = "mark";
            expect(gate.ran(await gate.call())).toBe(true);
            expect(await onlyNeed()).toMatchObject({ status: "cancelled", outcome: expect.stringContaining("nothing holds it any more") });
            await expect(h.approve(need.id)).rejects.toThrow(/already cancelled/);
            expect(h.woken).toEqual([]);
        });
    }

    it("once the guardrails let it through, the same call runs and its need closes, so no later yes runs it again", async () => {
        await gate.call();
        const need = await onlyNeed();
        expect(gate.ran(await gate.loosened())).toBe(true);
        expect(await onlyNeed()).toMatchObject({ status: "cancelled" });
        await expect(h.approve(need.id)).rejects.toThrow(/already cancelled/);
        expect(h.woken).toEqual([]);
    });

    const { forbidden } = gate;
    if (forbidden !== undefined) {
        it("a yes given before the owner set the guardrail to never lets nothing through after it, nor once it is lifted", async () => {
            await gate.call();
            await h.approve((await onlyNeed()).id);
            expect(gate.ran(await forbidden())).toBe(false);
            expect(gate.ran(await gate.call())).toBe(false);
        });
    }

    it("a person without the maintainer floor cannot answer it", async () => {
        await gate.call();
        const need = await onlyNeed();
        await expect(h.approve(need.id, { email: "panel@corp.com" })).rejects.toThrow(/Only the owner/);
        expect((await onlyNeed()).status).toBe("open");
    });
};
