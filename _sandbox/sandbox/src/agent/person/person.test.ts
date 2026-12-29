import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { waitFor } from "@intentic/testing/bun";
import { type AwayAnswers, parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { awayReply } from "../away/away-answers.js";
import { type CallAsk, personOf, type PersonTurn } from "./person.js";

/* What a card owes everybody, whichever runtime raised it: real parked cards, answered as the composer answers them. */

const COLOR: AskQuestion = {
    question: "Which color?",
    header: "Color",
    multiSelect: false,
    options: [
        { label: "Red", description: "" },
        { label: "Blue (Recommended)", description: "" },
    ],
};
const EDIT: CallAsk = { toolName: "Edit", displayName: "Edit file", title: "Edit this file?", path: "src/a.ts" };

const NOBODY_THERE: AwayAnswers = { answer: (requestId, card) => awayReply(requestId, card, { questions: "decide", minutes: 30 }), onChange: () => () => {} };

const turnWith = (over: Partial<PersonTurn> = {}, away?: AwayAnswers) => {
    const conversations = memoryFleet().conversations;
    const cards = parkedCards(conversations, undefined, undefined, undefined, away);
    const pushed: AgentEvent[] = [];
    const held: string[] = [];
    const via = {
        push: (event: AgentEvent): void => void pushed.push(event),
        hold: () => {
            held.push("held");
            return () => void held.push("released");
        },
    };
    const person = personOf({ cards, conversationId: "conv-1", signal: new AbortController().signal, ...over });
    // The card last drawn, answered as somebody pressing its button.
    const answer = (reply: { kind: "permission"; decision: "once" | "always" | "everything" | "deny"; feedback?: string } | { kind: "question"; answers: Record<string, string[]> }): void => {
        const card = pushed.findLast((event) => event.kind === "permission" || event.kind === "question");
        const requestId = card !== undefined && "requestId" in card ? card.requestId : "";
        // SAFETY: the reply the card asked for, under the id its frame carried.
        expect(cards.resolve({ ...reply, requestId } as AgentReply)).toBe("settled");
    };
    return { cards, pushed, held, via, person, answer };
};

describe("a question", () => {
    test("is drawn, holds the loop's watchdog while it waits, and is frozen as it was answered", async () => {
        const { cards, pushed, held, via, person, answer } = turnWith();
        const asked = person.ask({ questions: [COLOR] }, via);
        const card = pushed[0];
        expect(card).toMatchObject({ kind: "question", questions: [COLOR] });
        // Named with its conversation, so dismissing it can end the turn it stands in.
        expect(cards.conversationOf(card?.kind === "question" ? card.requestId : "")).toBe("conv-1");
        expect(held).toEqual(["held"]);
        answer({ kind: "question", answers: { "Which color?": ["Red"] } });
        expect(await asked).toMatchObject({ answers: { "Which color?": ["Red"] } });
        expect(pushed.at(-1)).toMatchObject({ kind: "resolved", reply: { answers: { "Which color?": ["Red"] } } });
        expect(held).toEqual(["held", "released"]);
    });

    // An ACP agent's forms and a Pi extension's dialogs parked with nothing to answer them, so a turn that asked one late in
    // the evening stood there until the morning.
    test("is answered while the owner is away", async () => {
        const { via, person } = turnWith({}, NOBODY_THERE);
        expect(await person.ask({ questions: [COLOR] }, via)).toMatchObject({ answers: { "Which color?": ["Blue (Recommended)"] }, night: { outcome: "picked" } });
    });

    test("that only asks for a yes waits for a person, however long they are gone", async () => {
        const { via, person, answer } = turnWith({}, NOBODY_THERE);
        const confirm: AskQuestion = { question: "Run it?", header: "Agent", multiSelect: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] };
        const asked = person.ask({ questions: [confirm], consent: true }, via);
        await new Promise((resolve) => setImmediate(resolve));
        answer({ kind: "question", answers: { "Run it?": ["No"] } });
        expect(await asked).toMatchObject({ answers: { "Run it?": ["No"] } });
    });

    test("is taken down by its own deadline, and by the turn's end", async () => {
        const dialog = new AbortController();
        const turn = new AbortController();
        const { via, person, pushed } = turnWith({ signal: turn.signal });
        const first = person.ask({ questions: [COLOR], signal: dialog.signal }, via);
        dialog.abort();
        expect(await first).toMatchObject({ cancelled: true });
        const second = person.ask({ questions: [COLOR] }, via);
        turn.abort();
        expect(await second).toMatchObject({ cancelled: true });
        // Nobody answered either, so neither card is frozen with an answer.
        expect(pushed.filter((event) => event.kind === "resolved").every((event) => !("reply" in event))).toBe(true);
    });
});

describe("a tool call", () => {
    test("is put on the per-tool card, its program clipped to what a card shows", async () => {
        const { pushed, via, person, answer } = turnWith();
        const asked = person.approve({ ...EDIT, program: { text: "x".repeat(3_000), language: "bash" } }, via);
        expect(pushed[0]).toMatchObject({
            kind: "permission",
            toolName: "Edit",
            title: "Edit this file?",
            path: "src/a.ts",
            alwaysLabel: "Don't ask again for Edit file",
            program: { text: "x".repeat(2_000), truncated: true },
        });
        answer({ kind: "permission", decision: "once" });
        expect(await asked).toEqual({ allow: true, always: false });
    });

    test("declined with a note goes back to the model in the person's words, and a bare no stops the turn", async () => {
        const { via, person, answer } = turnWith();
        const noted = person.approve(EDIT, via);
        answer({ kind: "permission", decision: "deny", feedback: " Use the other file. " });
        expect(await noted).toEqual({ allow: false, reason: "Use the other file." });
        const bare = person.approve(EDIT, via);
        answer({ kind: "permission", decision: "deny" });
        expect(await bare).toMatchObject({ allow: false, reason: expect.stringContaining("The user declined Edit and stopped the turn. STOP") });
    });

    // Codex and ACP answer an approval with one of a few fixed words, so the note was dropped with the card.
    test("declined with a note on a protocol with no room for one has the note said into the conversation", async () => {
        const told: string[] = [];
        const tell = async (words: string): Promise<void> => void told.push(words);
        const { via, person, answer } = turnWith({ tell });
        const noted = person.approve({ ...EDIT, wordless: true }, via);
        answer({ kind: "permission", decision: "deny", feedback: "Use the other file." });
        expect((await noted).allow).toBe(false);
        expect(told).toEqual(["The user declined Edit file and said:\n\nUse the other file."]);
        // Nothing was written beside this one, and nobody wrote the words a stopped turn is answered with.
        const bare = person.approve({ ...EDIT, wordless: true }, via);
        answer({ kind: "permission", decision: "deny" });
        await bare;
        const stopped = personOf({ ...turnWith(), tell, signal: AbortSignal.abort() }).approve({ ...EDIT, wordless: true }, via);
        expect(await stopped).toEqual({ allow: false, reason: "The turn was cancelled before you answered." });
        expect(told).toHaveLength(1);
    });

    // OpenCode's and an ACP agent's cards never read the grant, so a restart asked again for what was already allowed.
    test("already allowed on a card answered before a restart is not asked again", async () => {
        const grants = [{ always: false }];
        const { pushed, via, person, answer } = turnWith({ restoredGrant: () => grants.pop() });
        expect(await person.approve(EDIT, via)).toEqual({ allow: true, always: false });
        expect(pushed).toEqual([]);
        // The grant was for the one call.
        const again = person.approve(EDIT, via);
        expect(pushed).toHaveLength(1);
        answer({ kind: "permission", decision: "once" });
        await again;
    });

    test("allowed for good is not asked about again, unless the runtime keeps that itself and still asks", async () => {
        for (const keepsAlways of [false, true]) {
            const { pushed, via, person, answer } = turnWith({ keepsAlways });
            const first = person.approve(EDIT, via);
            answer({ kind: "permission", decision: "always" });
            expect(await first).toEqual({ allow: true, always: true });
            const second = person.approve(EDIT, via);
            expect(pushed.filter((event) => event.kind === "permission")).toHaveLength(keepsAlways ? 2 : 1);
            if (keepsAlways) {
                answer({ kind: "permission", decision: "once" });
            }
            expect(await second).toMatchObject({ allow: true });
        }
    });

    // An ACP agent's card files under the call's own title, which says too little of what a yes to it may cover.
    test("allowed for good covers what the ask says it does, which its button names", async () => {
        const { pushed, via, person, answer } = turnWith();
        const publish = (folder: string): CallAsk => ({ toolName: "Publish", lasting: { key: `"npm publish" in ${folder}`, label: `this exact command in ${folder}` } });
        const first = person.approve(publish("/srv/a"), via);
        expect(pushed[0]).toMatchObject({ toolName: "Publish", alwaysLabel: "Don't ask again for this exact command in /srv/a" });
        answer({ kind: "permission", decision: "always" });
        await first;
        expect(await person.approve(publish("/srv/a"), via)).toEqual({ allow: true, always: true });
        const elsewhere = person.approve(publish("/srv/b"), via);
        expect(pushed.filter((event) => event.kind === "permission")).toHaveLength(2);
        answer({ kind: "permission", decision: "once" });
        expect(await elsewhere).toEqual({ allow: true, always: false });
    });

    // Kept among the conversation's grants, so it outlasts the turn and is taken back under Access.
    test("allowed for good is the conversation's, kept under who pressed it, until it is taken back", async () => {
        const kept = new Map<string, string | undefined>();
        const toolGrants = { allowed: async (what: string) => kept.has(what), allow: async (what: string, by: string | undefined) => void kept.set(what, by) };
        const first = turnWith({ toolGrants });
        const asked = first.person.approve(EDIT, first.via);
        await waitFor(() => expect(first.pushed).toHaveLength(1));
        first.answer({ kind: "permission", decision: "always" });
        expect(await asked).toEqual({ allow: true, always: true });
        expect([...kept.keys()]).toEqual(["Edit"]);

        // A later turn of the same conversation.
        const next = turnWith({ toolGrants });
        expect(await next.person.approve(EDIT, next.via)).toEqual({ allow: true, always: true });
        expect(next.pushed).toEqual([]);

        kept.clear();
        const again = next.person.approve(EDIT, next.via);
        await waitFor(() => expect(next.pushed).toHaveLength(1));
        next.answer({ kind: "permission", decision: "once" });
        expect(await again).toEqual({ allow: true, always: false });
    });
});
