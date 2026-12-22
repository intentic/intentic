import type { LeftOpen, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import type { PersistedAgent } from "../registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../registry/agents-store.testing.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { leftOpenId } from "./left-open-read.js";
import { type LeftOpenDeps, onRunSettled, SORT_ANSWER, type SortAsk, type Sorted, sortPrompt, stillOpen } from "./left-open.js";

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

const item = (text: string, kind?: LeftOpenItem["kind"]): LeftOpenItem => (kind === undefined ? { id: leftOpenId(text), text } : { id: leftOpenId(text), text, kind });

const harness = (entry: PersistedAgent, sorted: Sorted | undefined) => {
    const asked: SortAsk[] = [];
    const recorded: (LeftOpen | undefined)[] = [];
    const deps: LeftOpenDeps = {
        entryOf: (id) => (id === entry.id ? entry : undefined),
        looped: () => false,
        sort: async (_id, ask) => {
            asked.push(ask);
            return sorted;
        },
        record: async (_id, leftOpen) => {
            recorded.push(leftOpen);
        },
        now: () => 1_000,
        logger: { info: () => undefined, warn: () => undefined },
    };
    return { deps, asked, recorded };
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

    test("a closing that names nothing, with nothing open before, asks no model and writes nothing", async () => {
        const { deps, asked, recorded } = harness(conversationEntry(), "none");
        await onRunSettled(deps, settledOf("Fixed it. Tests pass."));
        expect(asked).toEqual([]);
        expect(recorded).toEqual([]);
    });

    test("earlier items are handed to the sort, which clears what the turn finished", async () => {
        const before = { at: 1, run: "run-1", items: [item("Wire the emitter", "work")] };
        const { deps, asked, recorded } = harness(conversationEntry({ leftOpen: before }), "none");
        await onRunSettled(deps, settledOf("Wired the emitter into build.ts; its tests pass."));
        expect(asked[0]?.earlier).toEqual(before.items);
        expect(recorded).toEqual([undefined]);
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
        const child = isolatedAgent([], { placement: { kind: "worktree", branch: "agent/c1", repos: [], parent: "p1" } });
        for (const entry of [child, conversationEntry({ archivedAt: 5 })]) {
            const { deps, recorded } = harness(entry, "none");
            await onRunSettled(deps, settledOf());
            expect(recorded).toEqual([]);
        }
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

describe("the sort's answer", () => {
    test.each(["NONE", "None.", "work: None\nowner: none.\nship: N/A"])("%s says nothing is open", (reply) => {
        expect(SORT_ANSWER.read(reply)).toBe("none");
    });

    test("reads one kind and item per line, through the markup models add", () => {
        expect(SORT_ANSWER.read("- work: wire the emitter\n2. **owner**: approve the release\nship — next image\ncheck: None\nnoise")).toEqual([
            { kind: "work", text: "wire the emitter" },
            { kind: "owner", text: "approve the release" },
            { kind: "ship", text: "next image" },
        ]);
    });

    test("a reply in neither shape is unusable, so the walk asks the next model", () => {
        const value = SORT_ANSWER.read("I think the work is mostly done.");
        expect(SORT_ANSWER.unusable(value)).toEqual(expect.any(String));
    });
});

test("the prompt carries what was open before, and the end of a long closing", () => {
    const prompt = sortPrompt({ closing: `${"x".repeat(7_000)}THE END`, earlier: [item("Wire the emitter", "work")] });
    expect(prompt).toContain("- work: Wire the emitter");
    expect(prompt).toContain("THE END");
    expect(prompt.length).toBeLessThan(8_000);
});
