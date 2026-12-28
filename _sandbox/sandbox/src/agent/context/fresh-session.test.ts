import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { preambleNotes } from "../../sessions/vocabulary/prompt-envelope.js";
import { type FreshScope, freshFactsIfAny, freshNote, freshRefusal, freshReviewInstructions } from "./fresh-session.js";

// A fresh session on another conversation's work: whether one may open, and the words it is told the work is.

const ORIGIN = isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id: "origin-1" });
const entries = (...list: readonly PersistedAgent[]) => (id: string) => list.find((entry) => entry.id === id);

const opened = conversationEntry({ id: "review-1", identity: { startedBy: "agent:origin-1", fresh: { of: "origin-1", kind: "review", at: 1 } } });

test.each<[string, readonly PersistedAgent[], RegExp | undefined]>([
    ["a live origin with a copy of its own", [ORIGIN], undefined],
    ["a conversation that already exists", [ORIGIN, conversationEntry({ id: "review-1" })], /already exists/u],
    // A retry after an answer that never arrived is the same opening sent again, which the queue answers as a resend.
    ["the same opening sent again", [ORIGIN, opened], undefined],
    ["an origin that does not exist", [], /no conversation "origin-1"/u],
    ["an origin filed away", [{ ...ORIGIN, archivedAt: 5 }], /archived/u],
    ["an origin in the shared workspace", [conversationEntry({ id: "origin-1" })], /shared workspace/u],
    ["an origin on another machine", [{ ...ORIGIN, placement: { ...ORIGIN.placement, runner: "laptop" } }], /Move it here first/u],
    ["an origin with no work yet", [{ ...ORIGIN, placement: { ...ORIGIN.placement, repos: [] } }], /no work yet/u],
])("whether a fresh session may open: %s", (_what, list, refusal) => {
    const said = freshRefusal(entries(...list), "review-1", { conversationId: "origin-1", kind: "review" });
    expect(said).toEqual(refusal === undefined ? undefined : expect.stringMatching(refusal));
});

test("a fresh session refuses every runner origin, since a settled mirror may still have missed its last push", () => {
    const remote = { ...ORIGIN, placement: { ...ORIGIN.placement, runner: "laptop" } };
    expect(freshRefusal(entries(remote), "review-1", { conversationId: "origin-1", kind: "review" })).toMatch(/possibly stale mirror/u);
});

describe("what a fresh session is told", () => {
    const scope: FreshScope = {
        origin: { id: "origin-1", title: "Add rate limits" },
        kind: "review",
        cut: true,
        ranges: [
            { repo: "root", from: "1234567890abcdef1234" },
            { repo: "intentic", from: "fedcba0987654321fedc" },
        ],
    };
    const RANGES = ["- `git diff 1234567890ab...HEAD` (the workspace root)", "- `git -C intentic diff fedcba098765...HEAD`"].join("\n");

    // Its opener's kind decides where a report goes: the origin's own conversation, this chat, or the agent that asked.
    it.each([
        [{}, "your closing report goes to that conversation"],
        [{ kind: "ask" }, "unless the person you are working with sends it there"],
        [{ by: "home-1" }, "Your report goes to `home-1`"],
    ] as const)("reads each range from the checkout's root, and sends its report where %j says", (over, report) => {
        const note = freshNote({ ...scope, ...over });
        expect(note.text).toContain(RANGES);
        expect(note.text).toContain(report);
        // The note rides the preamble ahead of the person's words, so a `/code-review` typed after it still reads as the command.
        expect(preambleNotes(`${note.text}\n\n---\n\n/code-review`).map((each) => each.title)).toContain(note.title);
    });

    it("names no work, to the model or to Codex's reviewer, when the origin changed nothing or could not be cut", () => {
        expect(freshReviewInstructions(scope)).toContain(RANGES);
        for (const none of [{ ...scope, ranges: [] }, { ...scope, cut: false }]) {
            expect(freshNote(none).text).not.toContain("review these ranges");
            expect(freshReviewInstructions(none)).toBeUndefined();
        }
    });
});

const deps = (...list: readonly PersistedAgent[]) => ({
    agents: { entry: entries(...list) },
    // SAFETY: never reached: an origin this fresh session was not cut from is not read, so no method of it is called.
    agentWorktrees: {} as never,
    logger: { warn: () => undefined },
});
const fresh = isolatedAgent([{ repo: "root", base: "b".repeat(40) }], {
    id: "review-1",
    identity: { startedBy: "agent:origin-1", fresh: { of: "origin-1", kind: "review", at: 1 } },
});

test("a fresh session carries the note on the opening turn and after a compaction only, and no review scope without the cut", async () => {
    expect(await freshFactsIfAny(deps(ORIGIN, fresh), "review-1", fresh, 0)).toEqual({ note: expect.objectContaining({ title: "The work this session started from" }) });
    expect(await freshFactsIfAny(deps(ORIGIN, fresh), "review-1", fresh, 2)).toEqual({});
    expect(await freshFactsIfAny(deps(ORIGIN, fresh), "review-1", { ...fresh, compactedTurn: 1 }, 2)).toHaveProperty("note");
    // Started fresh by its person, its new session holds none of what the first one was told.
    expect(await freshFactsIfAny(deps(ORIGIN, fresh), "review-1", fresh, 2, true)).toHaveProperty("note");
});
