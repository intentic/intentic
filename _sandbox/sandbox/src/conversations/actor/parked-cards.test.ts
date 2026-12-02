import { memoryFleet } from "../registry/agents-registry.testing.js";
import { type NightAnswers, type NightCard, parkedCards, standingOn } from "./parked-cards.js";

// The registry decides what every client is told about a card's fate: a real answer versus the abort's stand-in is the
// one distinction it draws.

const onAbort = { kind: "question", requestId: "", cancelled: true } as const;

const OWNER_CALLER = { email: "owner@corp.com", tier: "owner" } as const;

// The cards of one fleet's actors, which every test not about a dispose parks in.
const cards = parkedCards(memoryFleet().conversations);

test("a user's answer settles the waiter and rides out as the frame that freezes the card", async () => {
    const { id, wait } = cards.create("question", onAbort);
    const settled = wait(new AbortController().signal);

    expect(cards.resolve({ kind: "question", requestId: id, answers: { Which: ["A"] } })).toBe("settled");

    const { reply, resolved } = await settled;
    expect(reply).toEqual({ kind: "question", requestId: id, answers: { Which: ["A"] } });
    expect(resolved).toEqual({ kind: "resolved", requestId: id, reply });
});

test("an abort settles the caller with its stand-in, but resolves the card as answered by nobody", async () => {
    const controller = new AbortController();
    const { id, wait } = cards.create("question", onAbort);
    const settled = wait(controller.signal);

    controller.abort();

    const { reply, resolved } = await settled;
    // The caller still gets a reply: the SDK's tool handler must never hang holding the turn open.
    expect(reply).toBe(onAbort);
    // But nobody chose it, so it must not replay as a decision: no reply, and the card freezes cancelled.
    expect(resolved).toEqual({ kind: "resolved", requestId: id });
});

test("a card already aborted before the wait resolves immediately, without registering", async () => {
    const { id, wait } = cards.create("question", onAbort);
    const { resolved } = await wait(AbortSignal.abort());

    expect(resolved).toEqual({ kind: "resolved", requestId: id });
    expect(cards.resolve({ kind: "question", requestId: id, cancelled: true })).toBe("missing");
});

test("a reply for another kind of card settles as the abort value rather than an answer", async () => {
    const { id, wait } = cards.create("question", onAbort);
    const settled = wait(new AbortController().signal);

    // Only a client bug produces this; the waiter's own kind is what its caller is typed against.
    cards.resolve({ kind: "plan", requestId: id, approve: true });

    const { reply, resolved } = await settled;
    expect(reply).toBe(onAbort);
    expect(resolved).toEqual({ kind: "resolved", requestId: id });
});

// A card restored from the journal answers to the id it was raised with one process ago, the id a replayed frame and
// saved draft still hold.
test("a restored card settles under its original id", async () => {
    const { id, wait } = cards.restore("r-restored", "question", onAbort, "c-1");
    expect(id).toBe("r-restored");
    const settled = wait(new AbortController().signal);

    expect(cards.resolve({ kind: "question", requestId: "r-restored", answers: { Which: ["B"] } })).toBe("settled");

    const { reply, resolved } = await settled;
    expect(reply).toEqual({ kind: "question", requestId: "r-restored", answers: { Which: ["B"] } });
    expect(resolved).toEqual({ kind: "resolved", requestId: "r-restored", reply });
});

test("only the first settle counts: a second reply for the same id finds nothing to resolve", async () => {
    const { id, wait } = cards.create("question", onAbort);
    const settled = wait(new AbortController().signal);

    expect(cards.resolve({ kind: "question", requestId: id, cancelled: true })).toBe("settled");
    expect(cards.resolve({ kind: "question", requestId: id, answers: { Which: ["A"] } })).toBe("missing");

    const { resolved } = await settled;
    expect(resolved).toEqual({ kind: "resolved", requestId: id, reply: { kind: "question", requestId: id, cancelled: true } });
});

// Who may answer is a card-level check here, not in the reply route, since a second copy of the list there is the one
// that goes stale. A refusal must leave the card standing.
const approver = { email: "bob@corp.com", tier: "collaborator" } as const;

test("a caller the card does not name is refused, and the card stays parked for one who is", async () => {
    const { id, wait } = cards.create("credential_offer", { kind: "credential_offer", requestId: "", approve: false }, "c-1", {
        mayAnswer: (caller) => (caller?.email === approver.email ? undefined : "Only bob@corp.com can release this credential"),
    });
    const settled = wait(new AbortController().signal);

    expect(cards.resolve({ kind: "credential_offer", requestId: id, approve: true }, { email: "eve@corp.com", tier: "maintainer" })).toEqual({
        refused: "Only bob@corp.com can release this credential",
    });
    // A stranger's no is refused too, or skipping a release on the approver's behalf becomes a denial-of-service.
    expect(cards.resolve({ kind: "credential_offer", requestId: id, approve: false }, { email: "eve@corp.com", tier: "maintainer" })).toEqual({
        refused: "Only bob@corp.com can release this credential",
    });
    // Still parked: the approver's own click settles it.
    expect(cards.resolve({ kind: "credential_offer", requestId: id, approve: true }, approver)).toBe("settled");

    const { reply, caller } = await settled;
    expect(reply).toEqual({ kind: "credential_offer", requestId: id, approve: true });
    // Who answered rides back on the settlement; the reply itself carries no sender.
    expect(caller).toEqual(approver);
});

test("a reply with no verified identity is refused where the card names anybody", async () => {
    const { id, wait } = cards.create("credential_offer", { kind: "credential_offer", requestId: "", approve: false }, "c-1", {
        mayAnswer: (caller) => (caller === undefined ? "No signed-in identity: only bob@corp.com can release this" : undefined),
    });
    const settled = wait(AbortSignal.abort());
    await settled;
    expect(cards.resolve({ kind: "credential_offer", requestId: id, approve: true })).toBe("missing");
});

// Every other card has no list, so an anonymous caller still answers it, with nothing attributed to anybody.
test("a card with no approver list settles for any caller, and records none", async () => {
    const { id, wait } = cards.create("question", onAbort);
    const settled = wait(new AbortController().signal);
    expect(cards.resolve({ kind: "question", requestId: id, answers: { Which: ["A"] } })).toBe("settled");
    expect((await settled).caller).toBeUndefined();
});

// A card lives with the conversation it was raised on, so the one dispose a discard or a purge goes through reaches it.
test("a card raised on a conversation names it, and that conversation's dispose settles it as its turn dying would", async () => {
    const { conversations } = memoryFleet();
    const held = parkedCards(conversations);
    const { id, wait } = held.create("question", onAbort, "c-held");
    const settled = wait(new AbortController().signal);
    expect(held.conversationOf(id)).toBe("c-held");

    await conversations.dispose(["c-held"]);

    expect(await settled).toEqual({ reply: onAbort, resolved: { kind: "resolved", requestId: id } });
    expect(held.conversationOf(id)).toBeUndefined();
    expect(held.resolve({ kind: "question", requestId: id, cancelled: true })).toBe("missing");
    expect(conversations.traces("c-held")).toEqual([]);
});

test("a card raised on no conversation names none, and outlives every conversation's dispose until it is answered", async () => {
    const { conversations } = memoryFleet();
    const held = parkedCards(conversations);
    const { id, wait } = held.create("question", onAbort);
    const settled = wait(new AbortController().signal);
    expect(held.conversationOf(id)).toBeUndefined();

    await conversations.dispose(["c-other"]);

    expect(held.resolve({ kind: "question", requestId: id, answers: { Which: ["A"] } })).toBe("settled");
    expect((await settled).reply).toEqual({ kind: "question", requestId: id, answers: { Which: ["A"] } });
});

// "Allow everything in this conversation": a standing yes kept per conversation, which answers every permission card a
// person could have allowed once, and nothing else.
describe("a conversation's standing yes", () => {
    const denied = { kind: "permission", requestId: "", decision: "deny" } as const;
    // `allowed` holds the conversations allowed everything, `marked` those marked to auto-approve, which answer a hard
    // rule's card too (roles/standing-answer.ts reads the real grants the same way).
    const standingCards = () => {
        const allowed = new Set<string>();
        const marked = new Set<string>();
        const kept: { conversationId: string; by: string | undefined }[] = [];
        const lines: Record<string, unknown>[] = [];
        const registry = parkedCards(
            memoryFleet().conversations,
            {
                allowed: async (conversationId, hardRule) => marked.has(conversationId) || (!hardRule && allowed.has(conversationId)),
                allow: async (conversationId, by) => {
                    allowed.add(conversationId);
                    kept.push({ conversationId, by });
                },
                failed: () => {},
            },
            undefined,
            (fields) => void lines.push(fields),
        );
        return { registry, allowed, marked, kept, lines };
    };
    const live = () => new AbortController().signal;

    test("answers a permission card at once, as everything, where the conversation holds it", async () => {
        const { registry, allowed } = standingCards();
        allowed.add("c-1");
        const { id, wait } = registry.create("permission", denied, "c-1");
        const { reply, resolved } = await wait(live());
        expect(reply).toEqual({ kind: "permission", requestId: id, decision: "everything" });
        // Frozen as answered, so the transcript records what ran under the standing yes.
        expect(resolved).toEqual({ kind: "resolved", requestId: id, reply });
    });

    test("answers a card held conversationless when the turn's handle names the conversation", async () => {
        const { registry, allowed } = standingCards();
        allowed.add("c-1");
        const { wait } = standingOn(registry, "c-1").create("permission", denied);
        expect((await wait(live())).reply).toMatchObject({ decision: "everything" });
    });

    test("never answers a card that always asks, one addressed to a named person, or any other kind", async () => {
        const { registry, allowed } = standingCards();
        allowed.add("c-1");
        const cardsInPlay = [
            registry.create("permission", denied, "c-1", { alwaysAsks: true }),
            registry.create("permission", denied, "c-1", { mayAnswer: () => undefined }),
            registry.create("question", onAbort, "c-1"),
            registry.create("permission", denied, "c-2"),
        ];
        const controller = new AbortController();
        const waits = cardsInPlay.map((card) => card.wait(controller.signal));
        await new Promise((resolve) => setTimeout(resolve, 5));
        controller.abort();
        for (const settled of await Promise.all(waits)) {
            expect(settled.resolved.reply).toBeUndefined();
        }
    });

    test("an everything answer keeps the yes and settles the conversation's other waiting cards with it", async () => {
        const { registry, kept } = standingCards();
        const first = registry.create("permission", denied, "c-1");
        const sibling = standingOn(registry, "c-1").create("permission", denied);
        const hard = registry.create("permission", denied, "c-1", { alwaysAsks: true });
        const elsewhere = registry.create("permission", denied, "c-2");
        const controller = new AbortController();
        const firstSettled = first.wait(controller.signal);
        const siblingSettled = sibling.wait(controller.signal);
        const hardSettled = hard.wait(controller.signal);
        const elsewhereSettled = elsewhere.wait(controller.signal);

        expect(registry.resolve({ kind: "permission", requestId: first.id, decision: "everything" }, OWNER_CALLER)).toBe("settled");

        expect((await firstSettled).reply).toMatchObject({ decision: "everything" });
        expect((await siblingSettled).reply).toMatchObject({ decision: "everything" });
        expect(kept).toEqual([{ conversationId: "c-1", by: OWNER_CALLER.email }]);
        controller.abort();
        expect((await hardSettled).resolved.reply).toBeUndefined();
        expect((await elsewhereSettled).resolved.reply).toBeUndefined();
    });

    // Asked as the card is raised, not once its raiser waits on it: the push announcing it waits for the answer, so a
    // conversation allowed everything never buzzes a phone for a card that freezes as Allowed (push/card-push.test.ts).
    test("a card it answers needs nobody told, known before anything waits on the card; one it may not answer still does", async () => {
        const { registry, allowed } = standingCards();
        allowed.add("c-1");
        const answered = registry.create("permission", denied, "c-1");
        const hard = registry.create("permission", denied, "c-1", { alwaysAsks: true });
        const elsewhere = standingOn(registry, "c-2").create("permission", denied);

        expect(await registry.waitsOnPerson(answered.id)).toBe(false);
        expect(await registry.waitsOnPerson(hard.id)).toBe(true);
        expect(await registry.waitsOnPerson(elsewhere.id)).toBe(true);
        expect(await registry.waitsOnPerson("raised-elsewhere")).toBeUndefined();
        expect((await answered.wait(live())).reply).toMatchObject({ decision: "everything" });
    });

    test("a grant that cannot be read answers nothing, and the card waits on a person", async () => {
        const failures: unknown[] = [];
        const registry = parkedCards(memoryFleet().conversations, {
            allowed: async () => {
                throw new Error("conversation-grants.json is unreadable");
            },
            allow: async () => undefined,
            failed: (cause) => failures.push(cause),
        });
        const { id, wait } = registry.create("permission", denied, "c-1");
        const settled = wait(live());

        expect(await registry.waitsOnPerson(id)).toBe(true);
        expect(failures).toHaveLength(1);
        expect(registry.resolve({ kind: "permission", requestId: id, decision: "once" })).toBe("settled");
        expect((await settled).reply).toMatchObject({ decision: "once" });
    });

    // The auto-approve mark (schemas/auto-approve.ts): wider than everything, so a hard rule's card goes too, but never one
    // whose yes reaches other conversations, nor one addressed to a named person.
    test("the auto-approve mark answers a hard rule's card, never a restart's or a named person's", async () => {
        const { registry, marked } = standingCards();
        marked.add("c-1");
        const hard = registry.create("permission", denied, "c-1", { alwaysAsks: true });
        expect(await registry.waitsOnPerson(hard.id)).toBe(false);
        expect((await hard.wait(live())).reply).toMatchObject({ decision: "everything" });

        const restart = registry.create("permission", denied, "c-1", { alwaysAsks: true, reachesOthers: true });
        const named = registry.create("permission", denied, "c-1", { mayAnswer: () => undefined });
        expect(await registry.waitsOnPerson(restart.id)).toBe(true);
        expect(await registry.waitsOnPerson(named.id)).toBe(true);
        const controller = new AbortController();
        const waits = [restart.wait(controller.signal), named.wait(controller.signal)];
        controller.abort();
        for (const settled of await Promise.all(waits)) {
            expect(settled.resolved.reply).toBeUndefined();
        }
    });

    // A mark put on while cards wait answers them then, not only the ones raised after it.
    test("asked again once a conversation is marked, its waiting cards settle, a hard rule's too, and nobody else's", async () => {
        const { registry, marked, lines } = standingCards();
        const routine = registry.create("permission", denied, "c-1");
        const hard = standingOn(registry, "c-1").create("permission", denied, undefined, { alwaysAsks: true });
        const restart = registry.create("permission", denied, "c-1", { alwaysAsks: true, reachesOthers: true });
        const elsewhere = registry.create("permission", denied, "c-2");
        const controller = new AbortController();
        const settled = [routine, hard, restart, elsewhere].map((card) => card.wait(controller.signal));
        await new Promise((resolve) => setTimeout(resolve, 5));

        marked.add("c-1");
        await registry.restand("ada@corp.com");

        expect((await settled[0])?.reply).toMatchObject({ decision: "everything" });
        expect((await settled[1])?.reply).toMatchObject({ decision: "everything" });
        // Whoever put the mark on answered them, on the card's own log line.
        expect(lines.filter((fields) => fields["by"] === "ada@corp.com").map((fields) => fields["requestId"])).toEqual([routine.id, hard.id]);
        controller.abort();
        expect((await settled[2])?.resolved.reply).toBeUndefined();
        expect((await settled[3])?.resolved.reply).toBeUndefined();
    });

    test("everything pressed on a card in a conversation leaves its waiting hard rule's card for a person", async () => {
        const { registry } = standingCards();
        const routine = registry.create("permission", denied, "c-1");
        const hard = registry.create("permission", denied, "c-1", { alwaysAsks: true });
        const controller = new AbortController();
        const hardSettled = hard.wait(controller.signal);
        const routineSettled = routine.wait(controller.signal);
        await new Promise((resolve) => setTimeout(resolve, 5));
        registry.resolve({ kind: "permission", requestId: routine.id, decision: "everything" }, OWNER_CALLER);
        expect((await routineSettled).reply).toMatchObject({ decision: "everything" });
        controller.abort();
        expect((await hardSettled).resolved.reply).toBeUndefined();
    });

    test("on a card no standing yes may answer, everything is the allow-once it can be, and nothing is kept", async () => {
        const { registry, kept } = standingCards();
        const { id, wait } = registry.create("permission", denied, "c-1", { alwaysAsks: true });
        const settled = wait(live());
        registry.resolve({ kind: "permission", requestId: id, decision: "everything" });
        expect((await settled).reply).toEqual({ kind: "permission", requestId: id, decision: "once" });
        expect(kept).toEqual([]);
    });
});

// What withdraws a card's lock-screen push: every card that stops waiting is heard once, answered or aborted, with the
// conversation it waited in, and a card refused to the wrong person is not heard at all, since it still waits.
test("each card that stops waiting is heard once with its conversation, and a refused answer is not heard", async () => {
    const heard: [string, string | undefined][] = [];
    const watched = parkedCards(memoryFleet().conversations, undefined, (requestId, conversationId) => heard.push([requestId, conversationId]));
    const answered = watched.create("question", onAbort, "conv-1");
    const answering = answered.wait(new AbortController().signal);
    const guarded = watched.create("question", onAbort, "conv-1", { mayAnswer: () => "not yours" });
    const controller = new AbortController();
    void guarded.wait(controller.signal);

    expect(watched.resolve({ kind: "question", requestId: guarded.id, answers: {} })).toEqual({ refused: "not yours" });
    expect(watched.resolve({ kind: "question", requestId: answered.id, answers: { Which: ["A"] } })).toBe("settled");
    await answering;
    expect(watched.resolve({ kind: "question", requestId: answered.id, answers: { Which: ["B"] } })).toBe("missing");
    controller.abort();

    expect(heard).toEqual([
        [answered.id, "conv-1"],
        [guarded.id, "conv-1"],
    ]);
});

// A card a standing yes answers stops waiting like any other, and one held conversationless is heard under the
// conversation its turn raised it for, the one whose devices were told it waited.
test("a card the standing yes answers is heard too, under the conversation that raised it", async () => {
    const heard: [string, string | undefined][] = [];
    const watched = parkedCards(
        memoryFleet().conversations,
        { allowed: async (conversationId) => conversationId === "c-1", allow: async () => {}, failed: () => {} },
        (requestId, conversationId) => heard.push([requestId, conversationId]),
    );
    const { id, wait } = standingOn(watched, "c-1").create("permission", { kind: "permission", requestId: "", decision: "deny" });
    expect((await wait(new AbortController().signal)).reply).toMatchObject({ decision: "everything" });
    expect(heard).toEqual([[id, "c-1"]]);
});

// Whether a card ever reached a person could not be established from the logs. Each step of its life is one line, and
// none carries the card's words or an answer's text.
test("logs a card raised, answered with its verdict and by whom, and another cancelled with why", async () => {
    const lines: { fields: Record<string, unknown>; message: string }[] = [];
    const logged = parkedCards(memoryFleet().conversations, undefined, undefined, (fields, message) => void lines.push({ fields, message }));
    const permission = logged.create("permission", { kind: "permission", requestId: "", decision: "deny" }, "c-1");
    const allowed = permission.wait(new AbortController().signal);
    logged.resolve({ kind: "permission", requestId: permission.id, decision: "once" }, OWNER_CALLER);
    await allowed;
    const question = logged.create("question", onAbort, "c-1");
    await question.wait(AbortSignal.timeout(0));
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(lines.map((line) => line.message)).toEqual(["card: permission raised", "card: permission answered", "card: question raised", "card: question cancelled"]);
    expect(lines[0]?.fields).toEqual({ conversationId: "c-1", requestId: permission.id, kind: "permission" });
    expect(lines[1]?.fields).toMatchObject({ conversationId: "c-1", decision: "once", by: OWNER_CALLER.email });
    expect(lines[3]?.fields).toMatchObject({ requestId: question.id, reason: "its deadline passed unanswered" });
});

// A card the owner's guardrails queued (guard/queue/queued-asks.ts) reads apart from one a turn waited on, on every line.
test("logs a queued card as queued for the owner, and says so on its answer too", async () => {
    const lines: { fields: Record<string, unknown>; message: string }[] = [];
    const logged = parkedCards(memoryFleet().conversations, undefined, undefined, (fields, message) => void lines.push({ fields, message }));
    const queued = logged.create("permission", { kind: "permission", requestId: "", decision: "deny" }, "c-1", { queued: true });
    const allowed = queued.wait(new AbortController().signal);
    logged.resolve({ kind: "permission", requestId: queued.id, decision: "once" }, OWNER_CALLER);
    await allowed;

    expect(lines.map((line) => line.message)).toEqual(["card: permission queued for the owner", "card: permission answered"]);
    expect(lines[0]?.fields).toEqual({ conversationId: "c-1", requestId: queued.id, kind: "permission", queued: true });
    expect(lines[1]?.fields).toMatchObject({ queued: true, decision: "once" });
});

// Night hours (agent/night): the registry answers a card the turn marked as one they may answer, while they are in force.
const nightOf = (asleep: { value: boolean }): NightAnswers => ({
    answer: (requestId, card) => {
        if (!asleep.value) {
            return undefined;
        }
        return "plan" in card
            ? { kind: "plan", requestId, approve: true, night: { outcome: "approved", until: "07:00" } }
            : { kind: "question", requestId, answers: { Which: ["A (Recommended)"] }, night: { outcome: "picked", until: "07:00" } };
    },
    recheckMs: 5,
});
const ASKED: NightCard = { questions: [{ question: "Which", header: "Which", multiSelect: false, options: [] }] };

test("while the owner sleeps, an agent's own question is answered as it is raised, and its push is never sent", async () => {
    const lines: [Record<string, unknown>, string][] = [];
    const sleeping = parkedCards(memoryFleet().conversations, undefined, undefined, (fields, message) => lines.push([fields, message]), nightOf({ value: true }));
    const { id, wait } = sleeping.create("question", onAbort, "c-1", { night: ASKED });

    // Known before the frame announcing it goes out, and before anything waits on it: nobody is told it waits.
    expect(await sleeping.waitsOnPerson(id)).toBe(false);
    const { reply, resolved } = await wait(new AbortController().signal);
    expect(reply).toEqual({ kind: "question", requestId: id, answers: { Which: ["A (Recommended)"] }, night: { outcome: "picked", until: "07:00" } });
    // The frozen card carries the mark, so the morning reader sees the sandbox chose.
    expect(resolved).toEqual({ kind: "resolved", requestId: id, reply });
    expect(lines.find(([, message]) => message === "card: question answered")?.[0]).toMatchObject({ by: "night hours" });
});

test("a card that names no night, as a consent gate or a permission does, waits for a person whatever the hour", async () => {
    const sleeping = parkedCards(memoryFleet().conversations, undefined, undefined, undefined, nightOf({ value: true }));
    const { id, wait } = sleeping.create("question", onAbort, "c-1");
    const settled = wait(new AbortController().signal);

    expect(await sleeping.waitsOnPerson(id)).toBe(true);
    expect(sleeping.resolve({ kind: "question", requestId: id, answers: { Which: ["B"] } })).toBe("settled");
    expect((await settled).reply).toEqual({ kind: "question", requestId: id, answers: { Which: ["B"] } });
    expect(await sleeping.waitsOnPerson(id)).toBe(false);
});

test("a question raised in the evening and left unanswered is answered once the night begins", async () => {
    const asleep = { value: false };
    const evening = parkedCards(memoryFleet().conversations, undefined, undefined, undefined, nightOf(asleep));
    const { id, wait } = evening.create("question", onAbort, "c-1", { night: ASKED });
    const settled = wait(new AbortController().signal);

    expect(await evening.waitsOnPerson(id)).toBe(true);
    asleep.value = true;
    const { reply } = await settled;
    expect(reply).toMatchObject({ kind: "question", requestId: id, night: { outcome: "picked" } });
    // Answered by the night, so a person's late reply finds nothing left to answer.
    expect(evening.resolve({ kind: "question", requestId: id, answers: { Which: ["B"] } })).toBe("missing");
});

test("a person's reply never carries night hours' mark, whatever the request said", async () => {
    const { id, wait } = cards.create("plan", { kind: "plan", requestId: "", approve: false });
    const settled = wait(new AbortController().signal);

    cards.resolve({ kind: "plan", requestId: id, approve: true, night: { outcome: "approved", until: "07:00" } });

    expect((await settled).reply).toEqual({ kind: "plan", requestId: id, approve: true });
});
