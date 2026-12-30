import type { LeftOpen, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import type { LeftOpenHeld, PersistedAgent } from "../registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../registry/agents-store.testing.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { leftOpenId } from "./left-open-read.js";
import {
    answered,
    cardAnswered,
    type LeftOpenDeps,
    onRunSettled,
    onRunStarted,
    SORT_ANSWER,
    type SortAsk,
    type Sorted,
    sortPrompt,
    stillOpen,
    type WaitingCard,
    whatHappened,
} from "./left-open.js";

const CLOSING = [
    "Fixed the refusal notice on the Desktop toggles.",
    "",
    "## Not done",
    "- Skills switches can still hold a refused click without saying why.",
    "- I didn't look at either page in a running app.",
].join("\n");

const settledOf = (closing = CLOSING, extra: Partial<DomainEventMap["run.settled"]> = {}): DomainEventMap["run.settled"] => ({
    conversationId: "c1",
    run: "run-2",
    actor: undefined,
    speaker: undefined,
    failure: undefined,
    closing,
    ...extra,
});

const item = (text: string, kind?: LeftOpenItem["kind"], asks?: LeftOpenItem["asks"]): LeftOpenItem => ({
    id: leftOpenId(text),
    text,
    ...(kind === undefined ? {} : { kind }),
    ...(asks === undefined ? {} : { asks }),
});
const PERSON = { kind: "person", email: "ann@example.test" } as const;

const harness = (
    entry: PersistedAgent,
    sorted: Sorted | undefined,
    { landed = false, goesOn = false, meanwhile = (held: LeftOpenHeld): LeftOpenHeld => held, cards = [[]] as (readonly WaitingCard[])[] } = {},
) => {
    let read = 0;
    const asked: SortAsk[] = [];
    const recorded: (LeftOpen | undefined)[] = [];
    const stale: boolean[] = [];
    let held: LeftOpenHeld = entry;
    const deps: LeftOpenDeps = {
        entryOf: (id) => (id === entry.id ? entry : undefined),
        looped: () => false,
        landed: () => landed,
        goesOn: () => goesOn,
        // What waits as the closing is read, then what still does once the sort answered.
        cards: async () => cards[Math.min(read++, cards.length - 1)] ?? [],
        sort: async (_id, ask) => {
            asked.push(ask);
            held = meanwhile(held);
            return sorted;
        },
        record: async (_id, change) => {
            held = change(held);
            recorded.push(held.leftOpen);
        },
        stale: (_id, is) => void stale.push(is),
        now: () => 1_000,
        logger: { info: () => undefined, warn: () => undefined },
    };
    return { deps, asked, recorded, stale, held: () => held };
};

describe("as a turn settles", () => {
    test("what the closing left is sorted; the check it skipped and the shipping still ahead are dropped", async () => {
        const { deps, asked, recorded } = harness(conversationEntry(), [
            { kind: "work", text: "Skills switches still hold a refused click silently" },
            { kind: "check", text: "Pages not looked at in a running app" },
            { kind: "ship", text: "Daemon rebuild before the notice shows" },
            { kind: "owner", text: "Commit and deploy the changes" },
        ]);
        await onRunSettled(deps, settledOf());
        expect(asked).toHaveLength(1);
        expect(recorded).toEqual([{ at: 1_000, run: "run-2", items: [item("Skills switches still hold a refused click silently", "work")] }]);
    });

    // 2026-12-25: an orchestrator's owner was offered its next steps back, "start d19", at each report it gave on the way.
    test("what the agent goes on to by itself is not kept, and the sort is told that it goes on", async () => {
        const { deps, asked, recorded } = harness(conversationEntry(), [{ kind: "plan", text: "Start the terminal slice next" }], { goesOn: true });
        await onRunSettled(deps, settledOf());
        expect(recorded).toEqual([undefined]);
        const told = "goes on by itself after this reply";
        expect([sortPrompt(asked[0]!).includes(told), sortPrompt({ ...asked[0]!, goesOn: false }).includes(told)]).toEqual([true, false]);
    });

    test("a question is kept as one, by how it is answered, ahead of the work nobody has to answer for", async () => {
        const { deps, recorded } = harness(conversationEntry(), [
            { kind: "work", text: "Fold the other three pages the same way" },
            { kind: "yesno", text: "Should the old column be dropped?" },
            { kind: "ask", text: "Which account should the export use: work or personal?" },
            { kind: "owner", text: "Sign in to the registry" },
        ]);
        await onRunSettled(deps, settledOf("Built it. Should the old column be dropped?"));
        expect(recorded[0]?.items).toEqual([
            item("Should the old column be dropped?", "owner", "yes-no"),
            item("Which account should the export use: work or personal?", "owner", "open"),
            item("Sign in to the registry", "owner"),
            item("Fold the other three pages the same way", "work"),
        ]);
    });

    // 2026-12-30, a-tracked-check-my9trkas1g: "Done" to a step nothing followed from opened a turn that only checked it.
    test("a step or a no that nothing follows from says so, and one the agent goes on from does not", async () => {
        const { deps, recorded } = harness(conversationEntry(), [
            { kind: "owner", text: "Turn on notifications in the phone app", ends: true },
            { kind: "owner", text: "Plug the phone in so the build can be installed" },
            { kind: "yesno", text: "Should I also clear the caches?", ends: true },
            { kind: "yesno", text: "Should the release wait for the review?" },
            { kind: "owner", text: "Decide which account the export uses", ends: true },
            { kind: "owner", text: "Provide the sudo password for the build machine", ends: true },
        ]);
        await onRunSettled(deps, settledOf("Built it. Should I also clear the caches?"));
        expect(recorded[0]?.items).toEqual([
            { ...item("Turn on notifications in the phone app", "owner"), ends: true },
            item("Plug the phone in so the build can be installed", "owner"),
            { ...item("Should I also clear the caches?", "owner", "yes-no"), ends: true },
            item("Should the release wait for the review?", "owner", "yes-no"),
            // An answer and a value are what the agent waits for, whatever the model called them.
            item("Decide which account the export uses", "owner", "open"),
            { ...item("Provide the sudo password for the build machine", "owner"), secret: true },
        ]);
    });

    test("what the agent does next is read off the end of a step or a question, and never kept in its words", () => {
        const lines = [
            "owner: Turn on notifications under More > Notifications => nothing",
            "owner: Add the runner under Devices → Runners → Add runner => checks that it answers",
            "yesno: Should I also clear the caches? => **Nothing**, they stay.",
            "yesno: Should the header show it as live? => leaves the header as it is",
            "yesno: Should I remove the icon? => makes no changes",
            "yesno: Do you still use the old runner?=>removes it",
            "owner: Sign in to the registry",
            "work: Fold the other pages => nothing",
        ];
        expect(SORT_ANSWER.read(lines.join("\n"))).toEqual([
            { kind: "owner", text: "Turn on notifications under More > Notifications", ends: true },
            { kind: "owner", text: "Add the runner under Devices → Runners → Add runner" },
            { kind: "yesno", text: "Should I also clear the caches?", ends: true },
            { kind: "yesno", text: "Should the header show it as live?", ends: true },
            { kind: "yesno", text: "Should I remove the icon?", ends: true },
            { kind: "yesno", text: "Do you still use the old runner?" },
            { kind: "owner", text: "Sign in to the registry" },
            { kind: "work", text: "Fold the other pages" },
        ]);
    });

    // 2026-12-26, radio-d48f: both questions stood again under "Could also do", as the same two things to press Do it on.
    test("what a question already asks about is not offered beside it", async () => {
        const { deps, recorded } = harness(conversationEntry(), [
            { kind: "yesno", text: "Can I restart everything on rog now to add the 80 GB?" },
            { kind: "ask", text: "Should I also clear the discarded checkouts and the compiler cache in shinobi-society?" },
            { kind: "work", text: "Clear discarded checkouts and compiler cache in shinobi-society" },
            { kind: "work", text: "Restart everything on rog to add 80 GB" },
            { kind: "work", text: "Clear the generated motion files in shinobi-society" },
        ]);
        await onRunSettled(deps, settledOf("Can I restart everything on rog now to add the 80 GB?"));
        expect(recorded[0]?.items.map(({ text }) => text)).toEqual([
            "Can I restart everything on rog now to add the 80 GB?",
            "Should I also clear the discarded checkouts and the compiler cache in shinobi-society?",
            "Clear the generated motion files in shinobi-society",
        ]);
    });

    test("a closing that names nothing, with nothing open before, asks no model and writes nothing", async () => {
        const { deps, asked, recorded } = harness(conversationEntry(), "none");
        await onRunSettled(deps, settledOf("Fixed it. Tests pass."));
        expect(asked).toEqual([]);
        expect(recorded).toEqual([]);
    });

    // 2026-12-23: a closing that ended "Nothing is left to do here." kept the item a small model was asked about.
    test("a closing that says nothing is left clears what was open without asking a model", async () => {
        const before = { at: 1, run: "run-1", items: [item("Wire the emitter", "work")] };
        const { deps, asked, recorded } = harness(conversationEntry({ leftOpen: before }), [{ kind: "work", text: "Wire the emitter" }]);
        await onRunSettled(deps, settledOf("Wired it. Nothing is left to do here."));
        expect(asked).toEqual([]);
        expect(recorded).toEqual([undefined]);
    });

    test("a person who wrote since has answered what was asked; what only they can do, and work, still stand", async () => {
        const before = {
            at: 1,
            run: "run-1",
            items: [item("Should the old column be dropped?", "owner", "yes-no"), item("Sign in to the registry", "owner"), item("Wire the emitter", "work")],
        };
        const spoken = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(spoken.deps, settledOf("Dropped it.", { said: "Yes, drop it" }));
        expect(spoken.asked[0]?.earlier).toEqual([item("Sign in to the registry", "owner"), item("Wire the emitter", "work")]);
        // A watch that fired answered nothing, unless the reader wrote into its turn.
        const woken = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(woken.deps, settledOf("The release is out.", { speaker: { kind: "sandbox" } }));
        expect(woken.asked[0]?.earlier).toEqual(before.items);
        const spokenInto = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(spokenInto.deps, settledOf("Dropped it.", { speaker: { kind: "sandbox" }, said: "Yes, drop it" }));
        expect(spokenInto.asked[0]?.earlier).toEqual(before.items.slice(1));
    });

    test("the last question answered clears the card with no model asked", async () => {
        const before = { at: 1, run: "run-1", items: [item("Should the old column be dropped?", "owner", "yes-no")] };
        const { deps, asked, recorded } = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(deps, settledOf("Dropped it; its tests pass.", { said: "Yes" }));
        expect(asked).toEqual([]);
        expect(recorded).toEqual([undefined]);
    });

    test("a land the sandbox already ran is not asked for", async () => {
        const sorted: Sorted = [{ kind: "owner", text: "Approve the merge" }];
        const landed = harness(conversationEntry(), sorted, { landed: true });
        await onRunSettled(landed.deps, settledOf());
        expect(landed.recorded).toEqual([undefined]);
        const held = harness(conversationEntry(), sorted);
        await onRunSettled(held.deps, settledOf());
        expect(held.recorded[0]?.items).toEqual([item("Approve the merge", "owner")]);
    });

    test("earlier items are handed to the sort, which clears what the turn finished", async () => {
        const before = { at: 1, run: "run-1", items: [item("Wire the emitter", "work")] };
        const { deps, asked, recorded } = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(deps, settledOf("Wired the emitter into build.ts; its tests pass."));
        expect(asked[0]?.earlier).toEqual(before.items);
        expect(recorded).toEqual([undefined]);
    });

    // Retold by each closing's sort, a question lost what it was about within a few turns, and its id with every wording.
    test("an earlier item that still stands is kept as it was, id and words", async () => {
        const before = { at: 1, run: "run-1", items: [item("Should the unused exports be retired?", "owner", "yes-no"), item("Wire the emitter", "work"), item("Stream the export", "work")] };
        const { deps, recorded } = harness(conversationEntry({ leftOpen: before }), [{ kind: "work", text: "Name the columns" }, { kept: 1 }, { kept: 3 }, { kept: 9 }]);
        await onRunSettled(deps, settledOf());
        expect(recorded[0]?.items).toEqual([before.items[0]!, item("Name the columns", "work"), before.items[2]!]);
    });

    test("a rollout an older record holds is not handed on", async () => {
        const before = { at: 1, run: "run-1", items: [item("Wire the emitter", "work"), item("Next image", "rollout")] satisfies LeftOpenItem[] };
        const { deps, asked } = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(deps, settledOf());
        expect(asked[0]?.earlier).toEqual([item("Wire the emitter", "work")]);
    });

    test("with no model for the job, the closing's own lines stand, unsorted", async () => {
        const { deps, recorded } = harness(conversationEntry(), undefined);
        await onRunSettled(deps, settledOf());
        expect(recorded[0]?.items.map((left) => left.text)).toEqual([
            "Skills switches can still hold a refused click without saying why.",
            "I didn't look at either page in a running app.",
        ]);
        expect(recorded[0]?.items.every((left) => left.kind === undefined)).toBe(true);
    });

    test("with no model for the job, a question is still one", async () => {
        const { deps, recorded } = harness(conversationEntry(), undefined);
        await onRunSettled(deps, settledOf("Built it. Should the old column be dropped?"));
        expect(recorded[0]?.items).toEqual([item("Should the old column be dropped?", "owner", "yes-no")]);
    });

    test.each([
        ["failed", { failure: "the allowance ran out" }],
        ["stopped", { stopped: true as const }],
        ["booked to run again", { rerun: {} }],
    ])("a turn that %s is not read: its closing is not its account", async (_how, extra) => {
        const { deps, asked, recorded } = harness(conversationEntry(), "none");
        await onRunSettled(deps, settledOf(CLOSING, extra));
        expect(asked).toEqual([]);
        expect(recorded).toEqual([]);
    });

    test("a spawned child's closing is its parent's to carry, and an archived card's is not read", async () => {
        const cutFromParent = isolatedAgent([], { placement: { kind: "worktree", branch: "agent/c1", repos: [], parent: "p1" } });
        // Its parent's turns run on a runner, so it was cut from the main line (pen-4uny's workers, 2026-12-30).
        const ofRunnerParent = isolatedAgent([], { identity: { startedBy: "agent:p1" } });
        const reviewByAgent = isolatedAgent([], { identity: { fresh: { of: "c0", kind: "review", at: 1, by: "p1" } } });
        for (const entry of [cutFromParent, ofRunnerParent, reviewByAgent, conversationEntry({ archivedAt: 5 })]) {
            const { deps, asked, recorded } = harness(entry, [{ kind: "yesno", text: "Should the old column be dropped?" }]);
            await onRunSettled(deps, settledOf());
            expect([asked, recorded]).toEqual([[], []]);
        }
    });
});

// 2026-12-26, radio-d48f: "Can I restart everything on rog now?" was answered No, the closing said "tell me when a restart
// suits you", and the next card asked when to restart.
describe("what the reader has answered", () => {
    const RESTART = item("Can I restart everything on rog now to add the 80 GB?", "owner", "yes-no");
    const MENTIONED = "I cleared the caches.\n\n**Still open:** the extra 80 GB needs everything on rog to stop. Tell me when a restart suits you.";
    const after = (pick: "no" | "yes" | "skip", words?: string) =>
        conversationEntry(answered({ leftOpen: { at: 1, run: "run-1", items: [RESTART] } }, { items: [RESTART.id], answers: { [RESTART.id]: { pick, ...(words === undefined ? {} : { words }) } } }, 5) as Partial<PersistedAgent>);
    const AGAIN: Sorted = [{ kind: "ask", text: "When to restart everything on rog to add 80 GB" }, { kind: "work", text: "Remove the motion files" }];
    const left = async (entry: PersistedAgent, closing: string) => {
        const { deps, recorded, asked, held } = harness(entry, AGAIN);
        await onRunSettled(deps, settledOf(closing, { said: "No." }));
        return { texts: recorded[0]?.items.map(({ text }) => text), ask: asked[0]!, answers: held().leftOpenAnswered };
    };

    test("is taken off and remembered with its answer, which the sort is given with the reader's words", async () => {
        const entry = after("no");
        expect([entry.leftOpen, entry.leftOpenAnswered]).toEqual([undefined, [{ text: RESTART.text, pick: "no" }]]);
        const prompt = sortPrompt((await left(entry, MENTIONED)).ask);
        expect(prompt).toContain(`- ${RESTART.text} → no`);
        expect(prompt).toContain("WHAT THE READER WROTE, WHICH THE REPLY ANSWERS:\n---\nNo.\n---");
        expect(sortPrompt({ closing: MENTIONED, earlier: [], goesOn: false })).not.toMatch(/the reader has answered|WROTE/u);
    });

    test.each(["no", "skip"] as const)("does not come back for being mentioned, where the answer was %s", async (pick) => {
        expect((await left(after(pick), MENTIONED)).texts).toEqual(["Remove the motion files"]);
    });

    test("comes back where the closing asks it outright, and then stands without its old answer", async () => {
        const { texts, answers } = await left(after("no"), "The disk is full now. Can I restart everything on rog after all?");
        expect(texts).toEqual(["When to restart everything on rog to add 80 GB", "Remove the motion files"]);
        expect(answers).toEqual([]);
    });

    test("may come back after a yes, or a no with words to it: neither closes the matter", async () => {
        for (const entry of [after("yes"), after("no", "not before six")]) {
            expect((await left(entry, MENTIONED)).texts).toHaveLength(2);
        }
    });

    test("in a message of their own is told to the sort beside the question, then and at later closings, and holds nothing back", async () => {
        const entry = conversationEntry({ leftOpen: { at: 1, run: "run-1", items: [RESTART] } });
        // The line quotes the question the words were written under where it asked several.
        const under = harness(entry, "none");
        await onRunSettled(under.deps, settledOf(MENTIONED, { said: `> ${RESTART.text}\n\nnot today` }));
        expect(under.held().leftOpenAnswered).toEqual([{ text: RESTART.text, words: `> ${RESTART.text} not today` }]);
        const typed = harness(entry, "none");
        await onRunSettled(typed.deps, settledOf(MENTIONED, { said: "1. not today" }));
        expect(sortPrompt(typed.asked[0]!)).toContain(`BEFORE THEY WROTE WHAT FOLLOWS:\n1. ${RESTART.text}`);
        expect(typed.held()).toEqual(expect.objectContaining({ leftOpen: undefined, leftOpenAnswered: [{ text: RESTART.text, words: "1. not today" }] }));
        const later = harness({ ...entry, ...typed.held() } as PersistedAgent, AGAIN);
        await onRunSettled(later.deps, settledOf(MENTIONED));
        expect(sortPrompt(later.asked[0]!)).toContain(`- ${RESTART.text} → 1. not today`);
        expect(later.recorded[0]?.items).toHaveLength(2);
    });

    test("is not made up for a question the card's own message quotes as unanswered, nor kept for one asked again", async () => {
        const entry = conversationEntry({ leftOpen: { at: 1, run: "run-1", items: [RESTART] } });
        const quoted = harness(entry, "none");
        await onRunSettled(quoted.deps, settledOf(MENTIONED, { said: `Drop it?\n→ Yes.\n\n${RESTART.text}\n→ No answer yet.` }));
        expect(quoted.held().leftOpenAnswered).toBeUndefined();
        const again = harness(entry, AGAIN);
        await onRunSettled(again.deps, settledOf(MENTIONED, { said: "what else is on that disk?" }));
        expect([again.recorded[0]?.items.length, again.held().leftOpenAnswered]).toEqual([2, []]);
    });

    // 2026-12-28, needle-7w3t: "Press Try again on the card to add the runner" stood beside "Add the runner named…", which
    // the reader had sent back unanswered with a picture of how it failed.
    describe("a step the card's message sent back unanswered", () => {
        const ADD = item("Add the runner named radarsu-worker in Devices → radarsu-worker → Runners", "owner");
        const SECRET = item("Remove the sudo password from Secrets", "owner");
        const NEXT = "**Press Try again on that card; it should work now.** I'm watching for it to come online.";
        const sent = (...texts: string[]) => ["Do you still need the GitLab runner?\n→ No.", ...texts.map((text) => `${text}\n→ No answer yet.`)].join("\n\n");
        const read = async (sorted: Sorted | undefined, said: string | undefined, { closing = NEXT, goesOn = false, items = [ADD] } = {}) => {
            const { deps, asked, recorded } = harness(conversationEntry({ leftOpen: { at: 1, run: "run-1", items } }), sorted, { goesOn });
            await onRunSettled(deps, settledOf(closing, said === undefined ? {} : { said }));
            return { ask: asked[0], texts: recorded.at(-1)?.items.map(({ text }) => text) };
        };
        const RESTATED: Sorted = [{ kind: "owner", text: "Press Try again on the card to add the runner" }, { kept: 1 }];

        test("is listed as the closing asks for it now, once, whatever the sort says still stands", async () => {
            for (const goesOn of [true, false]) {
                expect((await read(RESTATED, sent(ADD.text), { goesOn })).texts).toEqual(["Press Try again on the card to add the runner"]);
            }
        });

        test("is not told to the sort as open, nor as something the reader wrote", async () => {
            const prompt = sortPrompt((await read("none", sent(ADD.text))).ask!);
            expect(prompt).not.toContain(ADD.text);
            expect(prompt).toContain("---\nDo you still need the GitLab runner? → No.\n---");
        });

        test("goes with an ending that asks for nothing, and stands through a closing on the way", async () => {
            expect((await read("none", sent(ADD.text), { closing: "Built it." })).texts).toBeUndefined();
            for (const sorted of ["none", [{ kind: "work", text: "Name the columns" }]] satisfies Sorted[]) {
                expect((await read(sorted, sent(ADD.text), { closing: "Still building.", goesOn: true })).texts?.[0]).toBe(ADD.text);
            }
            expect((await read("none", sent(ADD.text), { closing: "Nothing is left to do.", goesOn: true })).texts).toBeUndefined();
        });

        test("stands where no model reads the closing and it names nothing", async () => {
            expect((await read(undefined, sent(ADD.text), { closing: "Built it." })).texts).toEqual([ADD.text]);
        });

        test("is told from one it gives an answer to, and from one it does not mention", async () => {
            const { ask } = await read("none", `${ADD.text}\n→ Done.\n\n${sent()}`, { items: [ADD, SECRET] });
            expect(ask?.earlier).toEqual([SECRET]);
            expect(ask?.answers).toEqual([{ text: ADD.text, words: "Done." }]);
            expect(ask?.said).toContain("→ Done.");
            expect((await read([{ kept: 1 }], sent(ADD.text), { items: [ADD, SECRET] })).texts).toEqual([SECRET.text]);
        });
    });

    test("by an older editor, which says no answer, is remembered as dealt with", () => {
        expect(answered({ leftOpen: { at: 1, run: "run-1", items: [RESTART] } }, {}, 5)).toEqual({ leftOpen: undefined, leftOpenAnswered: [{ text: RESTART.text }] });
    });

    test("is dated where no message says it, for the next turn to be told", () => {
        const bell = { ...item("Turn on notifications", "owner"), ends: true as const };
        const held = { leftOpen: { at: 1, run: "r", items: [bell, item("Plug the phone in", "owner"), item("Add an index", "work")] } };
        const answers = { [bell.id]: { pick: "done" }, [leftOpenId("Plug the phone in")]: { pick: "done" }, [leftOpenId("Add an index")]: { pick: "skip" } } as const;
        expect(answered(held, { answers }, 5).leftOpenAnswered).toEqual([
            { text: "Turn on notifications", pick: "done", at: 5 },
            { text: "Plug the phone in", pick: "done" },
            { text: "Add an index", pick: "skip", at: 5 },
        ]);
    });

    test("keeps the last few, each once", () => {
        const many = Array.from({ length: 20 }, (_, index) => item(`Offer ${String(index)}`, "work"));
        const once = answered({ leftOpen: { at: 1, run: "r", items: [RESTART, ...many] } }, {}, 5);
        const twice = answered({ ...once, leftOpen: { at: 2, run: "r2", items: [many[19]!] } }, {}, 6);
        expect(twice.leftOpenAnswered).toHaveLength(12);
        expect(twice.leftOpenAnswered?.at(-1)).toEqual({ text: "Offer 19" });
        expect(twice.leftOpenAnswered?.filter(({ text }) => text === "Offer 19")).toHaveLength(1);
    });
});

describe("the next list after a reply", () => {
    const pin = item("Move the demo site's pinned extension version", "work");
    const stacks = item("Start each stack description with what the stack is", "work");
    const earlier = (...items: LeftOpenItem[]) => conversationEntry({ leftOpen: { run: "r1", at: 1, items } });
    const wanted = (...items: LeftOpenItem[]) => ["Do this too:", ...items.map(({ text }) => `- ${text}`)].join("\n");

    test("kale-3zjv: three fixes taken up cannot be kept by number or copied beside new bugs", async () => {
        const fixes = ["Fix geek metrics", "Reduce docker calls", "Fix the traffic helper"].map((text) => item(text, "work"));
        const { deps, asked, recorded, held } = harness(earlier(...fixes), [
            { kept: 1 },
            { kept: 2 },
            { kept: 3 },
            { kind: "work", text: fixes[0]!.text },
            { kind: "yesno", text: "Shall I fix the 502 error message and the leftover Steam picture after the sandbox falls asleep?" },
            { kind: "work", text: "The unfixed 502 error shown when opening an app while the sandbox wakes." },
            { kind: "work", text: "The unfixed leftover Steam picture that stays on screen after the sandbox falls asleep." },
        ]);
        await onRunSettled(
            deps,
            settledOf("All three fixes are written. Shall I fix the 502 and the leftover picture?", {
                said: `Reopen Steam\n→ You do it.\n\n${wanted(...fixes)}`,
            }),
        );
        expect(asked[0]?.earlier).toEqual([]);
        expect(recorded[0]?.items.map(({ text }) => text)).toEqual([
            "Shall I fix the 502 error message and the leftover Steam picture after the sandbox falls asleep?",
        ]);
        expect(held().leftOpenAnswered).toEqual(fixes.map(({ text }) => ({ text, pick: "do" })));
    });

    test("seal-c5q2: a Done reply and two requested changes leave no release reminder or duplicate", async () => {
        const reload = item("Reload the editor", "owner");
        const { deps, recorded, held } = harness(earlier(reload, pin, stacks), [
            { kind: "owner", text: reload.text },
            { kind: "work", text: pin.text },
            { kind: "work", text: "Build and deploy the public demo site so the new Deployments view appears there, since it has not been started." },
        ]);
        await onRunSettled(
            deps,
            settledOf("Both are done. The demo site updates after its next build and deploy.", {
                said: `${reload.text}\n→ Done.\n\n${wanted(pin, stacks)}`,
            }),
        );
        expect(recorded).toEqual([undefined]);
        expect(held().leftOpenAnswered?.map(({ text }) => text)).toEqual([reload.text, pin.text, stacks.text]);
    });

    test("cub-yg9z: the last offer taken can lead to a different offer in plain prose", async () => {
        const usage = item("Read Grok token usage", "work");
        const price = item("Read Grok dollar cost", "work");
        const { deps, recorded } = harness(earlier(usage), [{ kind: "work", text: price.text }]);
        await onRunSettled(deps, settledOf("Token usage is shown. Cost could be added from the same summary.", { said: wanted(usage) }));
        expect(recorded[0]?.items).toEqual([price]);
    });

    test("a new question on the same subject does not reopen the work that led to it", async () => {
        const usage = item("Read Grok token usage", "work");
        const price = "Should I read Grok dollar cost?";
        const { deps, recorded } = harness(earlier(usage), [
            { kind: "work", text: usage.text },
            { kind: "yesno", text: price },
        ]);
        await onRunSettled(deps, settledOf(`Token usage is shown. ${price}`, { said: wanted(usage) }));
        expect(recorded[0]?.items.map(({ text }) => text)).toEqual([price]);
    });

    test("a fresh request for a key still gets its masked field even when filed as a plain errand", async () => {
        const text = "Provide the API key for staging";
        const { deps, recorded } = harness(conversationEntry({ leftOpenAnswered: [{ text, pick: "done" }] }), [{ kind: "owner", text }]);
        await onRunSettled(deps, settledOf("## Still open\n- Staging has no credentials."));
        expect(recorded[0]?.items[0]?.secret).toBe(true);
    });

    test("only the chosen rows go, and the untouched ones follow new work even if listed first", async () => {
        const fresh = item("Add a screenshot", "work");
        const { deps, asked, recorded } = harness(earlier(stacks, pin), [{ kept: 1 }, { kind: "work", text: fresh.text }]);
        await onRunSettled(
            deps,
            settledOf("Pinned it. I can add a screenshot.", { said: `Zrób też to:\n- ${pin.text} → only on staging\n\nWhat about the rest?` }),
        );
        expect(asked[0]?.earlier).toEqual([stacks]);
        expect(asked[0]?.answers).toEqual([{ text: pin.text, pick: "do", words: "only on staging" }]);
        expect(recorded[0]?.items).toEqual([fresh, stacks]);
    });

    test("does not mistake another list, a mere mention or a longer offer for a selection", async () => {
        const longer = item(`${pin.text} and run the tests`, "work");
        const { deps, asked, recorded } = harness(earlier(pin, stacks, longer), undefined);
        await onRunSettled(deps, settledOf("Done.", { said: `For later:\n- ${pin.text}\n\n${wanted(longer)}\n\nWhat about '${stacks.text}'?` }));
        expect(asked[0]?.earlier).toEqual([pin, stacks]);
        expect(recorded[0]?.items).toEqual([pin, stacks]);
    });

    test("an actual failed attempt can return, even without a sorter", async () => {
        for (const sorted of [undefined, [{ kind: "work", text: pin.text }]] satisfies (Sorted | undefined)[]) {
            const { deps, recorded } = harness(earlier(pin), sorted);
            await onRunSettled(deps, settledOf(`## Still open\n- ${pin.text}`, { said: wanted(pin) }));
            expect(recorded[0]?.items.map(({ text }) => text)).toEqual([pin.text]);
        }
    });

    // For a day (2026-12-29) only ten English words told an unfinished task from a finished one, and the rest went unsaid.
    test.each([
        ["not done, in other words", stacks.text, "The pin is moved. The stack descriptions aren't rewritten: they need a new field first."],
        ["skipped", stacks.text, "The pin is moved. I skipped the stack descriptions, which start from a field that isn't there."],
        ["named, then spoken of", stacks.text, "The pin is moved. As for each stack description: I looked at it. It has to wait for the new field."],
        ["named by its place alone", stacks.text, "The first is in. The second failed: the API refused the key."],
        ["listed under what did not work", pin.text, `I couldn't finish one of them:\n- ${pin.text}`],
        ["told again as it stood", "The stack list isn't sorted", "The pin is moved. The stack list isn't sorted: I ran out of time."],
        ["another language", "Przesuń przypiętą wersję rozszerzenia", "Nie przesunąłem przypiętej wersji rozszerzenia, bo rejestr milczy."],
    ])("a task taken up that the reply says was not done stays open: %s", async (_how, text, closing) => {
        const task = item(text, "work");
        const { deps, recorded } = harness(earlier(task), [{ kind: "work", text }]);
        await onRunSettled(deps, settledOf(closing, { said: wanted(task) }));
        expect(recorded[0]?.items).toEqual([task]);
    });

    test.each([
        "Both are in, and the site builds.",
        "The demo site's pinned extension version is moved. I didn't run the whole suite.",
        "The demo site no longer has its pinned extension version from October.",
        "Everything is done:\n- moved the demo site's pinned extension version\n- checked the page, which needed nothing",
    ])("one the reply shows done does not come back out of the answers: %s", async (closing) => {
        const refused = item("Skills switches hold a refused click silently", "work");
        const { deps, recorded } = harness(earlier(pin, refused), [pin, refused].map(({ text }) => ({ kind: "work", text })));
        await onRunSettled(deps, settledOf(`${closing}\nSkills switches now say why they refused a click.`, { said: wanted(pin, refused) }));
        expect(recorded).toEqual([undefined]);
    });

    const was = (text: string, pick: "done" | "skip") => conversationEntry({ leftOpenAnswered: [{ text, pick }] });
    const next = async (entry: PersistedAgent, sorted: Sorted, closing: string) => {
        const { deps, recorded } = harness(entry, sorted);
        await onRunSettled(deps, settledOf(`${closing}\n\n## Still open\n- The old logo.`));
        return recorded[0]?.items.map(({ text }) => text);
    };

    test("an errand done once is given out again where the reply orders it anew or says it is not done", async () => {
        const reload = "Reload the editor";
        const sorted: Sorted = [{ kind: "owner", text: reload }];
        expect(await next(was(reload, "done"), sorted, "I changed the theme too. Reload the editor to see it.")).toEqual([reload]);
        expect(await next(was(reload, "done"), sorted, "The editor isn't reloaded yet.")).toEqual([reload]);
        expect(await next(was(reload, "done"), sorted, "You reloaded the editor, so both changes show.")).toBeUndefined();
    });

    test("a secret turned down stays down while the reply only mentions it, as any other thing does", async () => {
        const text = "Provide the sudo password for rog";
        const mentioned = "The caches on rog need your sudo password. Tell me when one suits you.";
        expect(await next(was(text, "skip"), [{ kind: "secret", text }], mentioned)).toBeUndefined();
        expect(await next(was(text, "skip"), [{ kind: "secret", text }], "Can you give me the sudo password for rog after all?")).toEqual([text]);
    });

    test("the last answer to a thing is the one that counts: turned down once, taken up later, and not done", async () => {
        const again = "Stream the Excel export";
        const answers = [{ text: "Stream the Excel export instead of building it in memory", pick: "skip" as const }, { text: again, pick: "do" as const }];
        const entry = conversationEntry({ leftOpenAnswered: answers });
        expect(await next(entry, [{ kind: "work", text: again }], "The Excel export is still built in memory.")).toEqual([again]);
    });

    test("an offer turned down comes back where the reply asks about it outright, filed as work or not", async () => {
        const again = "Stream the Excel export";
        const entry = was("Stream the Excel export instead of building it in memory", "skip");
        expect(await next(entry, [{ kind: "work", text: again }], "The report ran out of memory twice. Want me to stream the export after all?")).toEqual([again]);
        expect(await next(entry, [{ kind: "work", text: again }], "The Excel export is still built in memory.")).toBeUndefined();
    });

    test("a fresh question survives a repeated Done errand, even when it has a new explanation", async () => {
        const remove = "Delete the test secret on the Secrets page";
        const { deps, recorded } = harness(conversationEntry({ leftOpenAnswered: [{ text: remove, pick: "done" }] }), [
            { kind: "owner", text: "Remove the test secret on the Secrets page, since only a person can delete it." },
            { kind: "yesno", text: "Should I rotate the other key?" },
        ]);
        await onRunSettled(deps, settledOf("That closes the secret. Should I rotate the other key?"));
        expect(recorded[0]?.items.map(({ text }) => text)).toEqual(["Should I rotate the other key?"]);
    });

    test("mirror-ja45: old questions copied beside a fresh request after a typed answer stay off the list", async () => {
        const who = item("Is that the right first user?", "owner", "yes-no");
        const start = item("Should I start with sleep, lid, lock and wake-up?", "owner", "yes-no");
        const { deps, recorded } = harness(earlier(who, start), [
            { kind: "yesno", text: who.text },
            { kind: "yesno", text: start.text },
            { kind: "ask", text: "Which licence should the release use?" },
        ]);
        await onRunSettled(
            deps,
            settledOf("Sleep, lock and wake-up are built. Which licence should the release use?", { said: "Go for all of it." }),
        );
        expect(recorded[0]?.items.map(({ text }) => text)).toEqual(["Which licence should the release use?"]);
    });
});

describe("while the closing is read", () => {
    const before = { at: 1, run: "run-1", items: [item("Wire the emitter", "work"), item("Sign in to the registry", "owner")] };

    test("a list the reader has written since is kept off the card, and one they have not stays", async () => {
        const spoken = harness(conversationEntry({ leftOpen: before }), "none");
        onRunStarted(spoken.deps, { conversationId: "c1", speaker: PERSON, errand: undefined });
        expect(spoken.stale).toEqual([true]);
        await onRunSettled(spoken.deps, settledOf(CLOSING, { said: "Do it" }));
        expect(spoken.stale.at(-1)).toBe(false);
        const woken = harness(conversationEntry({ leftOpen: before }), "none");
        onRunStarted(woken.deps, { conversationId: "c1", speaker: { kind: "sandbox" }, errand: undefined });
        onRunStarted(woken.deps, { conversationId: "c1", speaker: PERSON, errand: "ci-fix" });
        await onRunSettled(woken.deps, settledOf());
        expect(woken.stale).not.toContain(true);
    });

    test("it stays off through a turn booked to run again, and is back after one that failed for good", async () => {
        const { deps, stale } = harness(conversationEntry({ leftOpen: before }), "none");
        onRunStarted(deps, { conversationId: "c1", speaker: PERSON, errand: undefined });
        await onRunSettled(deps, settledOf(CLOSING, { failure: "overloaded", rerun: {}, said: "Do it" }));
        expect(stale).toEqual([true]);
        await onRunSettled(deps, settledOf(CLOSING, { failure: "overloaded", said: "Do it" }));
        expect(stale.at(-1)).toBe(false);
    });

    test("an item answered meanwhile stays off", async () => {
        const skipped = (held: LeftOpenHeld) => answered(held, { items: [before.items[1]!.id], answers: { [before.items[1]!.id]: { pick: "done" } } }, 5);
        const { deps, recorded } = harness(conversationEntry({ leftOpen: before }), [{ kept: 1 }, { kept: 2 }], { meanwhile: skipped });
        await onRunSettled(deps, settledOf());
        expect(recorded[0]?.items).toEqual([before.items[0]!]);
    });
});

describe("stillOpen", () => {
    const earlier = [item("Wire the emitter", "work")];

    test("a closing silent on earlier items leaves them standing when no model can say", () => {
        expect(stillOpen(undefined, earlier, undefined)).toEqual(earlier);
    });

    test("the same words twice are one item", () => {
        expect(stillOpen(undefined, [], [{ kind: "work", text: "Wire the emitter" }, { kind: "owner", text: "wire the emitter." }])).toEqual([item("Wire the emitter", "work")]);
    });
});

// 2026-12-26: "Should I also clear the discarded checkouts…?" came with a text field and no Yes or No.
test("a question yes or no answers gets those presses, however it was filed", () => {
    const asked = (kind: "ask" | "owner", text: string) => stillOpen(undefined, [], [{ kind, text }])[0]?.asks;
    expect([asked("ask", "Should I also clear the compiler cache?"), asked("owner", "Remove the other three icons too?"), asked("ask", "Which account should it use?")]).toEqual(["yes-no", "yes-no", "open"]);
});

test("a decision filed as an errand is asked as a question", () => {
    expect(stillOpen(undefined, [], [{ kind: "owner", text: "Decide on the tab lock suggestion" }, { kind: "owner", text: "Pick up the USB stick" }])).toEqual([
        item("Decide on the tab lock suggestion", "owner", "open"),
        item("Pick up the USB stick", "owner"),
    ]);
});

test("answering another agent's card is an errand, however the sort filed it", () => {
    const text = "answer fawn-8r92's approval card for deleting its leftover test files on jurek";
    for (const kind of ["owner", "ask"] as const) {
        expect(stillOpen(undefined, [], [{ kind, text }])).toEqual([item(text, "owner")]);
    }
});

// 2026-12-28: "answer fawn-8r92's approval card" was a row with Done and You do it, while the card itself stood elsewhere.
describe("a card that waits", () => {
    const fawn = { words: "Delete the leftover test files (fawn-8r92)", elsewhere: { conversationId: "fawn-8r92", need: "k2x9f" } };
    const own = { words: "The NPM_TOKEN secret" };
    const cardOf = (card: typeof fawn): LeftOpenItem => ({ ...item(card.words, "owner"), card: card.elsewhere });

    test("is told to the sort by number, and only where one waits", () => {
        const told = sortPrompt({ closing: "Done.", earlier: [], goesOn: false, cards: [own, fawn] });
        expect([told.includes("2. Delete the leftover test files (fawn-8r92)"), told.includes("card: <number>")]).toEqual([true, true]);
        expect(sortPrompt({ closing: "Done.", earlier: [], goesOn: false })).not.toContain("card: <number>");
    });

    test("of another conversation is kept as that card; this one's own is over its message box already", () => {
        expect(stillOpen(undefined, [], [{ card: 2 }, { card: 1 }, { card: 9 }], [own, fawn])).toEqual([cardOf(fawn)]);
    });

    test("is that card where the sort wrote its answering out as an errand", () => {
        const errand = [{ kind: "owner", text: "answer fawn-8r92's approval card for deleting its leftover test files on jurek" }] as const;
        expect(stillOpen(undefined, [], errand, [own, fawn])).toEqual([cardOf(fawn)]);
        expect(stillOpen(undefined, [], [{ kind: "owner", text: "Answer the secret card above" }], [own])).toEqual([]);
        // Two wait and neither is named: the words stand, since nobody can say which is meant.
        expect(stillOpen(undefined, [], [{ kind: "owner", text: "Answer the card above" }], [own, own])).toEqual([item("Answer the card above", "owner")]);
    });

    test("comes off once it is answered, and only it", () => {
        const held: LeftOpen = { at: 1, run: "run-1", items: [cardOf(fawn), item("Sign in", "owner")] };
        expect(cardAnswered(held, { conversationId: "fawn-8r92", need: "other" })).toBe(held);
        expect(cardAnswered(held, { conversationId: "fawn-8r92", need: "k2x9f" })?.items).toEqual([item("Sign in", "owner")]);
    });

    test("answered while the closing was read is not kept", async () => {
        const standing = harness(conversationEntry(), [{ card: 1 }], { cards: [[fawn]] });
        await onRunSettled(standing.deps, settledOf());
        expect(standing.recorded[0]?.items).toEqual([cardOf(fawn)]);
        const gone = harness(conversationEntry(), [{ card: 1 }], { cards: [[fawn], []] });
        await onRunSettled(gone.deps, settledOf());
        expect(gone.recorded).toEqual([undefined]);
    });
});

// 2026-12-28: "Provide sudo password" stood with a text field, whose words go out as a chat message.
test("an item that takes a secret says so, asked for or needed by work the agent offers", () => {
    const [asked, offered, remark] = stillOpen(undefined, [], [
        { kind: "secret", text: "Sudo password for radarsu-worker" },
        { kind: "work", text: "Clear the old CI leftovers, which needs your sudo password" },
        { kind: "work", text: "Rotate the signing key" },
    ]);
    expect([asked, offered, remark]).toEqual([
        { ...item("Sudo password for radarsu-worker", "owner"), secret: true },
        { ...item("Clear the old CI leftovers, which needs your sudo password", "work"), secret: true },
        item("Rotate the signing key", "work"),
    ]);
});

describe("what happened by itself", () => {
    const held: LeftOpen = { at: 1, run: "run-1", items: [item("Land the change", "owner"), item("Push the branch", "owner"), item("Land it, then restart the app", "owner"), item("Merge the two pages", "work")] };

    test("takes off only what a person was asked for that step alone", () => {
        expect(whatHappened(held, "land")?.items.map(({ text }) => text)).toEqual(["Push the branch", "Land it, then restart the app", "Merge the two pages"]);
        expect(whatHappened(held, "push")?.items.map(({ text }) => text)).toEqual(["Land the change", "Land it, then restart the app", "Merge the two pages"]);
    });

    test("leaves a list it settles nothing of as the same one, and clears one it empties", () => {
        const other: LeftOpen = { ...held, items: [item("Sign in to the registry", "owner")] };
        expect(whatHappened(other, "land")).toBe(other);
        expect(whatHappened({ ...held, items: [item("Land the change", "owner")] }, "land")).toBeUndefined();
        expect(whatHappened(undefined, "land")).toBeUndefined();
    });
});

test("the sort is told an earlier question as the question it was", () => {
    const earlier = [item("Drop it?", "owner", "yes-no"), item("Which one?", "owner", "open"), item("Sign in", "owner"), item("Wire it", "work"), item("Old line")];
    const asked = sortPrompt({ closing: "Done.", earlier, goesOn: false });
    for (const line of ["1. yesno: Drop it?", "2. ask: Which one?", "3. owner: Sign in", "4. work: Wire it", "5. unsorted: Old line"]) {
        expect(asked).toContain(line);
    }
});

describe("the sort's answer", () => {
    test.each(["NONE", "None.", "work: None\nowner: none.\nship: N/A"])("%s says nothing is open", (reply) => {
        expect(SORT_ANSWER.read(reply)).toBe("none");
    });

    test("reads one kind and item per line, through the markup models add", () => {
        expect(SORT_ANSWER.read("- work: wire the emitter\n* yesno: drop the old column?\n2. **owner**: approve the release\nship — next image\ncheck: None\nnoise")).toEqual([
            { kind: "work", text: "wire the emitter" },
            { kind: "yesno", text: "drop the old column?" },
            { kind: "owner", text: "approve the release" },
            { kind: "ship", text: "next image" },
        ]);
    });

    test.each([
        ["kept: 1, 3", [1, 3]],
        ["kept: 2 and 4", [2, 4]],
        ["kept: 1. Should the 38 exports go?", [1]],
    ])("reads which earlier items still stand: %s", (reply, kept) => {
        expect(SORT_ANSWER.read(reply)).toEqual(kept.map((number) => ({ kept: number })));
    });

    test("reads a secret asked for, and the card a reply points at", () => {
        expect(SORT_ANSWER.read("secret: the sudo password for radarsu-worker\ncard: 2")).toEqual([{ kind: "secret", text: "the sudo password for radarsu-worker" }, { card: 2 }]);
    });

    test("a reply in neither shape is unusable, so the walk asks the next model", () => {
        const value = SORT_ANSWER.read("I think the work is mostly done.");
        expect(SORT_ANSWER.unusable(value)).toEqual(expect.any(String));
    });
});

