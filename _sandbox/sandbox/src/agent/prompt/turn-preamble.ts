import { TURN_PREAMBLE_SEPARATOR } from "@intentic/constants";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { INJECTED, LITERAL_SLASH_NOTE_HEADER, WORKTREE_NOTE_HEADER } from "../../sessions/vocabulary/prompt-envelope.js";

// TurnNote is canonical and becomes wire text once, in composeWirePrompt; the parser half reads a stored prompt back.

// Shared with session recall, which cuts the same preamble off transcripts it indexes.
const SEPARATOR = TURN_PREAMBLE_SEPARATOR;

export const LITERAL_SLASH_NOTE: TurnNote = {
    title: "How to read this message",
    text:
        `${LITERAL_SLASH_NOTE_HEADER}\n\n` +
        "It opens with `/` but names no slash command available here: the leading token is the user's own words " +
        "(a route, a path, a filename). ",
};

// For runtimes with no isolation mechanism (Codex app-server, ACP: only cwd'd into their worktree), an absolute /work
// path lands in the SHARED checkout — this note is the only guard. Said in full once per session; later turns get only
// the short reminder.
export const WORKTREE_NOTE_TITLE = "Where this turn's files live";

export const worktreeNote = (worktree: string, root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text:
        `${WORKTREE_NOTE_HEADER}\n\n` +
        `This conversation works on its own git branch, checked out at \`${worktree}\`, and this runtime reaches ` +
        `it by working directory alone, so \`${root}\` is still the SHARED checkout every other agent is editing. ` +
        `Paths under \`${worktree}\` belong to this branch. An absolute \`${root}/…\` path (from a memory, ` +
        `an AGENTS.md, or an earlier turn) writes outside your branch, where the work is neither reviewed nor landed.`,
});

export const worktreeReminder = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text: `${WORKTREE_NOTE_HEADER}\n\n\`${root}\` is the shared checkout, not this branch.`,
});

// A fenced conversation's sandbox (conversations/worktrees/turn-sandbox.ts) holds only its folders and no git history.
// Placement determines whether the reference shelf is present; where present, it is read-only.
export const fencedNote = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text:
        `${WORKTREE_NOTE_HEADER}\n\n` +
        `This conversation is limited to some folders of the workspace, and it runs in a sandbox holding only those: ` +
        `\`${root}\` is its own checkout cut to them, and nothing else of the workspace is on this filesystem. The ` +
        `checkout has no git history, so \`git\` finds no repository here: the sandbox records your changes on the ` +
        `conversation's branch by itself. A folder that is absent is ` +
        `outside this conversation's folders. The reference shelf ` +
        `\`${root}/refs/\` is read-only here where these folders hold it at all. Temporary clones can live ` +
        `under \`$TMPDIR\`.`,
});

export const fencedReminder = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text: `${WORKTREE_NOTE_HEADER}\n\n\`${root}\` holds only this conversation's folders, and it has no git; your changes are recorded for you.`,
});

// A turn in a worktree of its own that the runtime sees AT the workspace root: a namespace runtime's bind mount, or the
// whole-workspace jail private conversations put every turn in (turn-sandbox.ts WholeJail). Either way the shared
// checkout is off this filesystem, and nothing else says so: on 2026-11-11 a linked task told to repair
// `/work/targowisko/.git` rewrote its own checkout's pointer instead, and jailed agents pruned and repaired the worktree
// records they saw as dangling. The git shim (bin/guard-shims/git) refuses those commands; this says why, so a turn asks
// the person rather than looking for a way round. `hidden` is the jail, where the other checkouts are gone too.
export const ownCheckoutNote = (root: string, hidden: boolean): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text:
        `${WORKTREE_NOTE_HEADER}\n\n` +
        `\`${root}\` here is this conversation's own checkout, on its own branch; its finished work lands in the shared ` +
        `workspace, which is not on this filesystem. So nothing run here can repair that workspace (a branch it is stuck on, ` +
        `a refused land). Back to main in the owner’s Changes view operates on that workspace. ${
            hidden
                ? "Other conversations' checkouts are hidden too, so git lists them as prunable; they are not. "
                : "Other conversations' checkouts are outside this turn's write scope. "
        }Worktree records and the main line belong to the sandbox: it refuses \`git worktree prune\`, \`repair\`, ` +
        `\`move\` and \`remove\`, and switching this checkout to the main line.`,
});

export const ownCheckoutReminder = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text: `${WORKTREE_NOTE_HEADER}\n\n\`${root}\` is this conversation's own checkout, not the shared workspace; worktree records and the main line belong to the sandbox.`,
});

// A conversation kept separate (its own answer to landing is no): the shared paragraphs say every clean turn's work goes in
// by itself, which is not true of this one, and they are cached across conversations, so the exception is said here. Said
// of the turn, on every turn the hold stands, so nothing has to take it back once the hold is lifted.
const KEPT_SEPARATE = "This conversation is kept separate: what this turn leaves stays on its own branch, not landed, saved as a version or backed up, until a person lands it.";

export const withKeptSeparate = (notes: readonly TurnNote[]): TurnNote[] => {
    const [where, ...rest] = notes;
    return where === undefined
        ? [{ title: WORKTREE_NOTE_TITLE, text: `${WORKTREE_NOTE_HEADER}\n\n${KEPT_SEPARATE}` }]
        : [{ ...where, text: `${where.text}\n\n${KEPT_SEPARATE}` }, ...rest];
};

// A conversation started with isolation off works in the shared checkout itself; the system block's "lands in the
// owner's tree" is not true of it, and nothing else says where it is.
export const sharedTreeNote = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text:
        `${WORKTREE_NOTE_HEADER}\n\n\`${root}\` here is the shared workspace itself, not a checkout of this ` +
        `conversation's own: every edit is live for the people and agents working there, with no land in between.`,
});

// Deliberately no note: the model reliably over-reacted to being told about a routine rebase, re-verifying builds
// unprompted. The human still sees it in the `worktree` frame; a rebase that doesn't apply is caught at land time
// (conversations/land.ts) instead of by prose.

// Notes go in front of the message, separated exactly once no matter how many passes add to them: merging, not nesting,
// since the parser anchors on the FIRST separator and a nested second one would leak through as the user's own words.
export const withTurnPreamble = (notes: readonly string[], prompt: string): string => {
    if (notes.length === 0) {
        return prompt;
    }
    const joined = notes.join("\n\n");
    return INJECTED.some(({ header }) => prompt.startsWith(header)) ? `${joined}\n\n${prompt}` : `${joined}${SEPARATOR}${prompt}`;
};

// The one place TurnNote[] becomes the wire string, right before a request leaves for its adapter (agent.routes.ts);
// everything upstream carries typed notes. The composed form exists only on the wire and in the provider's own session
// store.
export const composeWirePrompt = (notes: readonly TurnNote[], prompt: string): string =>
    withTurnPreamble(
        notes.map((note) => note.text),
        prompt,
    );
