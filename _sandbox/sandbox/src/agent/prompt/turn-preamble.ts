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
        "(a route, a path, a filename). Read the whole message as ordinary prose.",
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
        `Use relative paths, or absolute paths under \`${worktree}\`. An absolute \`${root}/…\` path (from a memory, ` +
        `an AGENTS.md, or an earlier turn) writes outside your branch, where the work is neither reviewed nor landed.`,
});

export const worktreeReminder = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text: `${WORKTREE_NOTE_HEADER}\n\nUse relative paths. \`${root}\` is the shared checkout, not this branch.`,
});

// A fenced conversation's sandbox (conversations/worktrees/turn-sandbox.ts) holds only its areas and no git history.
// Said once per session, because an agent that meets `git` failing or a folder missing spends calls looking for a way
// round both; same header as the note above, which is what this is about and what session recall already cuts at.
// The shelf sentence answers the guidance's `refs` entry, which tells every turn to clone into `refs/`: a fenced
// sandbox holds the shelf read-only, or not at all (turn-sandbox.ts checkoutArgs), and the stable guidance block cannot
// say so since it is the same for every placement.
export const fencedNote = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text:
        `${WORKTREE_NOTE_HEADER}\n\n` +
        `This conversation is limited to some areas of the workspace, and it runs in a sandbox holding only those: ` +
        `\`${root}\` is its own checkout cut to them, and nothing else of the workspace is on this filesystem. The ` +
        `checkout has no git history, so \`git\` finds no repository here: the sandbox records your changes on the ` +
        `conversation's branch by itself, so edit the files and leave committing to it. A folder that is absent is ` +
        `outside this conversation's areas; say so rather than looking for it elsewhere. The reference shelf ` +
        `\`${root}/refs/\` is read-only here where these areas hold it at all, so clone a codebase you are asked to ` +
        `study under \`$TMPDIR\` instead.`,
});

export const fencedReminder = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text: `${WORKTREE_NOTE_HEADER}\n\n\`${root}\` holds only this conversation's areas, and it has no git; your changes are recorded for you.`,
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
        `a refused land): tell the person to press Back to main in the Changes view. ${ 
        hidden
            ? "Other conversations' checkouts are hidden too, so git lists them as prunable; they are not. "
            : "Other conversations' checkouts are their own: read them, never edit them. " 
        }Worktree records and the main line belong to the sandbox: it refuses \`git worktree prune\`, \`repair\`, ` +
        `\`move\` and \`remove\`, and switching this checkout to the main line.`,
});

export const ownCheckoutReminder = (root: string): TurnNote => ({
    title: WORKTREE_NOTE_TITLE,
    text: `${WORKTREE_NOTE_HEADER}\n\n\`${root}\` is this conversation's own checkout, not the shared workspace; worktree records and the main line belong to the sandbox.`,
});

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
