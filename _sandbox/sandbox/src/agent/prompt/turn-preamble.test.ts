import { RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import { opensWithInjectedNote, stripInjectedPreamble, WORKSPACE_ROOT } from "@intentic/constants";
import { setupNoticeFor, SETUP_NOTICE_HEADER } from "../../workspace/layout/workspace-setup.js";
import { SKILL_CATALOG_NOTE_HEADER, SKILL_CATALOG_NOTE_TITLE } from "../../store/loaded-skills.js";
import { withRuntimeHistory } from "../../sessions/vocabulary/runtime-history.js";
import { withAttachmentNote } from "../../sessions/vocabulary/attachment-note.js";
import { checkpointNote } from "../checkpoints/checkpoint-worktree.js";
import {
    composeWirePrompt,
    fencedNote,
    LITERAL_SLASH_NOTE,
    ownCheckoutNote,
    ownCheckoutReminder,
    sharedTreeNote,
    WORKTREE_NOTE_TITLE,
    withTurnPreamble,
} from "./turn-preamble.js";
import {
    LEGACY_SPAWN_NOTE_HEADER,
    SPAWN_NOTE_HEADER,
    SPAWN_NOTE_TITLE,
    INJECTED,
    parsePromptEnvelope,
    parseQueuedPrompt,
    preambleNotes,
    stripTurnPreamble,
    WORKTREE_NOTE_HEADER,
} from "../../sessions/vocabulary/prompt-envelope.js";

const notice = `${SETUP_NOTICE_HEADER}\n(a dropped project arrives without them on purpose):\n- intentic: run \`pnpm install\` there first.`;
const note = `${SPAWN_NOTE_HEADER}\n\nThis sandbox can start full agents on any connected provider from your shell.`;

// Session recall indexes transcripts outside the sandbox and cuts the preamble with the recogniser in constants: a
// header added here that it does not recognise would be indexed as the user's own words.
test("every header the daemon parses is one session recall recognises and cuts at the same place", () => {
    expect(INJECTED.filter(({ header }) => !opensWithInjectedNote(header)).map(({ header }) => header)).toEqual([]);
    for (const { header } of INJECTED) {
        const wire = withTurnPreamble([`${header}\n\nbody of the note`], "fix the bug");
        expect([stripTurnPreamble(wire), stripInjectedPreamble(wire)]).toEqual(["fix the bug", "fix the bug"]);
    }
});

test("strip is the builder's inverse, for one note and for both", () => {
    expect(stripTurnPreamble(withTurnPreamble([notice], "fix the bug"))).toBe("fix the bug");
    expect(stripTurnPreamble(withTurnPreamble([note], "fix the bug"))).toBe("fix the bug");
    expect(stripTurnPreamble(withTurnPreamble([note, notice], "fix the bug"))).toBe("fix the bug");
});

test("the generated skill catalogue strips from provider history and keeps its disclosure title", () => {
    const catalogue = `${SKILL_CATALOG_NOTE_HEADER}\n\n- **quill** → \`${WORKSPACE_ROOT}/.agents/skills/quill/SKILL.md\``;
    const prompt = withTurnPreamble([catalogue], "draw one");

    expect(stripTurnPreamble(prompt)).toBe("draw one");
    expect(preambleNotes(prompt)).toEqual([{ title: SKILL_CATALOG_NOTE_TITLE, text: catalogue }]);
});

test("the literal-slash note moves the user's `/` off the front, and strip puts it back", () => {
    const prompt = "/workspace view does not remember the file tree";
    const sent = withTurnPreamble([LITERAL_SLASH_NOTE.text], prompt);
    expect(sent.startsWith("/")).toBe(false);
    expect(stripTurnPreamble(sent)).toBe(prompt);
    expect(stripTurnPreamble(withTurnPreamble([note, notice, LITERAL_SLASH_NOTE.text], prompt))).toBe(prompt);
});

test("the stale-only notice (the shape this workspace itself produces) strips like every other", () => {
    const stale = setupNoticeFor([
        {
            dir: "intentic",
            recipe: { ecosystem: "node", manager: "pnpm", command: "pnpm install", evidence: "pnpm-lock.yaml", marker: "node_modules" },
            state: "stale",
            unresolved: [{ dir: "", names: ["vue", "zod"] }],
        },
    ]);

    expect(stale).toEqual(expect.any(String));
    expect(stale).not.toContain(SETUP_NOTICE_HEADER);
    expect(stripTurnPreamble(withTurnPreamble([stale ?? ""], `Say "hello"`))).toBe(`Say "hello"`);
});

test("no notes ⇒ the prompt rides untouched, and strip leaves ordinary messages alone", () => {
    expect(withTurnPreamble([], "fix the bug")).toBe("fix the bug");
    expect(stripTurnPreamble("fix the bug")).toBe("fix the bug");
});

test("a user quoting the notice mid-message keeps their text: strip anchors on the START", () => {
    const quoted = `My sessions get appended:\n\n${notice}\n\n---\n\nDespite dependencies being installed!`;
    expect(stripTurnPreamble(quoted)).toBe(quoted);
});

test("only the FIRST separator is consumed: a prompt containing --- survives", () => {
    const prompt = "intro\n\n---\n\noutro";
    expect(stripTurnPreamble(withTurnPreamble([notice], prompt))).toBe(prompt);
});

test("a message that starts with a header but has no separator is left alone", () => {
    expect(stripTurnPreamble(notice)).toBe(notice);
});

// Two real layers add notes (honoured() per runtime, then harness-plan.ts's arm on top); nesting must never double
// the separator.
test("a second pass of notes merges into the first rather than nesting a separator", () => {
    const inner = withTurnPreamble([note], "fix the bug");
    const outer = withTurnPreamble([notice], inner);

    expect(outer.split("\n\n---\n\n")).toHaveLength(2);
    expect(outer.startsWith(SETUP_NOTICE_HEADER)).toBe(true);
    expect(outer).toContain(SPAWN_NOTE_HEADER);
    expect(stripTurnPreamble(outer)).toBe("fix the bug");
});

test("what strip removes, the split hands back: titled, whole, and in the order it was sent", () => {
    const sent = withTurnPreamble([note, notice], "fix the bug");

    expect(preambleNotes(sent)).toEqual([
        { title: SPAWN_NOTE_TITLE, text: note },
        { title: "Dependencies aren't installed yet", text: notice },
    ]);
    expect(stripTurnPreamble(sent)).toBe("fix the bug");
});

// A turn whose runtime sees its own worktree at the root (a namespace's bind mount, or the jail) cannot see the shared
// checkout: 2026-11-11's agents edited their own checkout's `.git` believing it the shared one, and jailed ones pruned and
// repaired the worktree records they saw as dangling.
test("the own-checkout note says whose checkout the root is and who keeps worktree records, once in full, then briefly", () => {
    for (const hidden of [false, true]) {
        const full = ownCheckoutNote(WORKSPACE_ROOT, hidden);
        expect(full.title).toBe(WORKTREE_NOTE_TITLE);
        expect(full.text.startsWith(`${WORKTREE_NOTE_HEADER}\n\n\`${WORKSPACE_ROOT}\` here is this conversation's own checkout`)).toBe(true);
        for (const said of ["not on this filesystem", "Back to main", "Changes view", "`git worktree prune`", "`repair`", "`move`", "`remove`", "main line"]) {
            expect(full.text).toContain(said);
        }
        expect(full.text.includes("prunable")).toBe(hidden);
    }

    const brief = ownCheckoutReminder(WORKSPACE_ROOT);
    expect(brief.text).toBe(
        `${WORKTREE_NOTE_HEADER}\n\n\`${WORKSPACE_ROOT}\` is this conversation's own checkout, not the shared workspace; worktree records and the main line belong to the sandbox.`,
    );

    // Under the worktree header, so it comes back off a stored prompt as a note and never as the user's words.
    for (const placed of [ownCheckoutNote(WORKSPACE_ROOT, true), brief, sharedTreeNote(WORKSPACE_ROOT)]) {
        const sent = composeWirePrompt([placed], "carry on");
        expect(stripTurnPreamble(sent)).toBe("carry on");
        expect(preambleNotes(sent)).toEqual([placed]);
    }
});

// The guidance tells every turn to clone a codebase it studies into `refs/`, and an unfenced checkout binds the shelf
// writable for it; a fenced sandbox holds it read-only or not at all (turn-sandbox.ts checkoutArgs), so its note says
// where the clone goes instead.
test("the fenced note says the shelf is read-only there and where a studied codebase is cloned instead", () => {
    const fenced = fencedNote(WORKSPACE_ROOT);
    expect(fenced.title).toBe(WORKTREE_NOTE_TITLE);
    expect(fenced.text).toContain(`\`${WORKSPACE_ROOT}/refs/\` is read-only here`);
    expect(fenced.text).toContain("under `$TMPDIR` instead");
    expect(preambleNotes(composeWirePrompt([fenced], "carry on"))).toEqual([fenced]);
});

// Stored prompts keep the header the note had when they were sent; retitling it must not leak them back into history.
// The checkpoint note rides the stored prompt like any other: read back, it is a titled note, not the user's words.
test("the checkpoint note comes back off a stored prompt under its own title", () => {
    const checkpoint = checkpointNote([{ repo: "root", sha: "abcdef0123456789", files: 2, title: "Agent: before this turn" }]);
    if (checkpoint === undefined) {
        throw new Error("a capture makes a note");
    }
    const sent = composeWirePrompt([checkpoint], "carry on");

    expect(stripTurnPreamble(sent)).toBe("carry on");
    expect(preambleNotes(sent)).toEqual([checkpoint]);
});

test("a prompt stored under the spawn note's old header still reads apart, under the title it had", () => {
    const stored = `${LEGACY_SPAWN_NOTE_HEADER}\n\nThis sandbox can start full agents on any connected provider from your shell.`;
    const sent = withTurnPreamble([stored, notice], "fix the bug");

    expect(preambleNotes(sent)).toEqual([
        { title: "Spawning child agents", text: stored },
        { title: "Dependencies aren't installed yet", text: notice },
    ]);
    expect(stripTurnPreamble(sent)).toBe("fix the bug");
});

// The notice is one string with two openings; the split has to find where the second begins.
test("the dependency notice's two halves come back as two rows", () => {
    const both =
        setupNoticeFor([
            {
                dir: "",
                recipe: { ecosystem: "node", manager: "pnpm", command: "pnpm install", evidence: "pnpm-lock.yaml", marker: "node_modules" },
                state: "needs-setup",
            },
            {
                dir: "intentic",
                recipe: { ecosystem: "node", manager: "pnpm", command: "pnpm install", evidence: "pnpm-lock.yaml", marker: "node_modules" },
                state: "stale",
                unresolved: [{ dir: "", names: ["vue"] }],
            },
        ]) ?? "";

    expect(preambleNotes(withTurnPreamble([both], "go"))).toMatchObject([
        { title: "Dependencies aren't installed yet" },
        { title: "Dependencies are behind" },
    ]);
});

test("the split stays silent exactly where the strip declines to cut", () => {
    expect(preambleNotes("fix the bug")).toEqual([]);
    expect(preambleNotes(`My sessions get appended:\n\n${notice}\n\n---\n\nDespite dependencies being installed!`)).toEqual([]);
    expect(preambleNotes(notice)).toEqual([]);
});

// Nesting order differs by store: the daemon's own record has the re-run note outermost, a provider's session store has
// the preamble outermost.
test("a re-run unwraps the same whichever way its note and the preamble are nested", () => {
    const sent = withTurnPreamble([notice], withResumeNote("fix the bug", RESUME_NOTES.auth));
    const recorded = withResumeNote(withTurnPreamble([notice], "fix the bug"), RESUME_NOTES.auth);

    for (const stored of [sent, recorded]) {
        const unwrapped = parsePromptEnvelope(stored);
        expect(unwrapped.spoken).toBe("fix the bug");
        expect(unwrapped.notes).toMatchObject([{ title: "Dependencies aren't installed yet" }]);
        expect(unwrapped.resume).toMatchObject({ kind: "notice" });
        expect(unwrapped.queued).toBe(withResumeNote("fix the bug", RESUME_NOTES.auth));
    }
});

// Unwrapping runs on every message, so it must return unstructured text unchanged.
test("an ordinary prompt unwraps to itself", () => {
    expect(parsePromptEnvelope("fix the bug")).toEqual({ spoken: "fix the bug", queued: "fix the bug", attachments: [], notes: [] });
    expect(parseQueuedPrompt("fix the bug")).toEqual({ spoken: "fix the bug", queued: "fix the bug", attachments: [], notes: [] });
});

// The layers as a Claude turn sends them (agent.routes.ts, harness-plan.ts, turn-resume.ts), each composed by its own builder.
describe("the envelope of a prompt as the daemon composes it", () => {
    const answered = { kind: "note", note: { title: "Picked back up after a sandbox restart", text: RESUME_NOTES.answered } } as const;
    const carried = [{ role: "user" as const, text: "pick a store" }];
    const spawning = { title: SPAWN_NOTE_TITLE, text: note };

    test("every layer comes back apart, and the words come back as they were typed and as they were queued", () => {
        const queued = withResumeNote("the second option", RESUME_NOTES.answered);
        const stored = composeWirePrompt([spawning], withAttachmentNote(withRuntimeHistory(queued, carried), [`${WORKSPACE_ROOT}/a.png`]));
        expect(parsePromptEnvelope(stored)).toEqual({
            spoken: "the second option",
            queued,
            attachments: [`${WORKSPACE_ROOT}/a.png`],
            notes: [spawning],
            handoff: { history: carried, resume: answered },
        });
    });

    test("without a handoff the re-run note is the envelope's own, whichever side of the preamble it sits", () => {
        const queued = withResumeNote("ship the parser", RESUME_NOTES.restart);
        const restart = { kind: "notice", text: "Sandbox back; picked up where it left off. Its background jobs ended.", reason: "restart" } as const;
        const expected = { spoken: "ship the parser", queued, attachments: [`${WORKSPACE_ROOT}/a.png`], resume: restart };
        const sent = withAttachmentNote(queued, [`${WORKSPACE_ROOT}/a.png`]);
        expect(parsePromptEnvelope(composeWirePrompt([spawning], sent))).toEqual({ ...expected, notes: [spawning] });
        expect(parseQueuedPrompt(sent)).toEqual({ ...expected, notes: [] });
    });

    test("an attachment-only message has no words, only its files", () => {
        const files = [`${WORKSPACE_ROOT}/a.png`];
        expect(parsePromptEnvelope(withAttachmentNote("", files))).toEqual({ spoken: "", queued: "", attachments: files, notes: [] });
    });

    // Sent again, it is `<re-run note>\n\n` with the attachment note after it, the one shape where the note starts the rest.
    test("a re-run of an attachment-only message still has no words, only its files", () => {
        const files = [`${WORKSPACE_ROOT}/a.png`];
        const queued = withResumeNote("", RESUME_NOTES.answered);
        const expected = { spoken: "", queued, attachments: files, notes: [], resume: answered };
        expect(parsePromptEnvelope(withAttachmentNote(queued, files))).toEqual(expected);
    });

    // A queued prompt never carries the preamble, so words that merely open like a note are the user's own there.
    test("a queued prompt opening like a note keeps it as words, where a stored one hands it back as a note", () => {
        const typed = withTurnPreamble([note], "why does this say that?");
        expect(parseQueuedPrompt(typed)).toEqual({ spoken: typed, queued: typed, attachments: [], notes: [] });
        expect(parsePromptEnvelope(typed)).toEqual({
            spoken: "why does this say that?",
            queued: "why does this say that?",
            attachments: [],
            notes: [spawning],
        });
    });
});
