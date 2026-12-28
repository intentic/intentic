import { noticeCode, type ResumeNoticeReason } from "./sandbox-notice.js";
import type { TranscriptRow, TurnNote } from "./transcript.js";

// What a resumed turn's prompt says happened; lives on the wire since the client must recognise it too.
export const RESTART_LOSSES = "The sandbox ended the turn's in-process helpers. Background jobs and dev servers ended on a container restart; a daemon-only restart may preserve kept jobs and terminal sessions. A container recreation clears /tmp, including scripts and screenshots; check before relying on any file there. Retained helper edits stay in .claude/worktrees/agent-*. Keep evidence that must survive in /work/.intentic/records/artifacts/.";

// The shared prefix lets a joining window reuse the existing bubble, not render the note as a new message.
// What follows the note is the original request repeated; `answered` carries the user's actual answer instead.
const REPEATED =
    "The interrupted request is repeated below, where part of it was already completed in this session, continue from that point instead of starting over.";
export const RESUME_NOTES = {
    auth: `The Claude credential that interrupted this conversation has been renewed, and this turn resumed automatically. ${REPEATED}`,
    outage: `The model provider was briefly unavailable and interrupted this conversation; this turn resumed automatically. ${REPEATED}`,
    // The internet was gone, not the provider (2026-12-28). Its own note rather than `outage`: "briefly" was untrue of a
    // connection that was out all night, and the work may have gone stale meanwhile, which only the hours say.
    offline: `The sandbox's internet connection dropped and interrupted this conversation, possibly hours ago, and this turn has been sent again. ${REPEATED}`,
    restart: `The sandbox restarted while this turn was running, which stopped it, and this turn resumed automatically once it came back. ${REPEATED}`,
    // Anything that killed a turn with no remedy of its own: a runtime that hung, a harness that crashed.
    stopped: `The previous attempt at this request stopped before it finished, and it has been sent again. ${REPEATED}`,
    // Killed because the sandbox ran out of memory, its runtime alone or the whole daemon with it (2026-11-05), and sent
    // again by the sandbox once memory had stayed free. What the boot's post-mortem named rides the tail
    // (resumeNoteWith). Its own note rather than `stopped` or `restart`: the model has to hear what it must not do again,
    // since a turn that comes back and starts the same unbounded build is the runaway a second time.
    memory: `The sandbox ran out of memory while this turn was running, and this turn was killed to free it; it has been sent again by itself once memory had stayed free. Every background job, dev server and other process this turn started is gone, so check before relying on any of them. Run builds and tests one at a time rather than several at once, and do not repeat whatever grew without limit: if it was a command or a job of yours, bound it, split it or run it on less before running it again. ${REPEATED}`,
    // Three notes, one allowance failure: `limit` continues, `switched` opens fresh, `refused` says the opposite.
    limit: `The model provider's usage allowance ran out while this turn was running, which stopped it, and it has been sent again. ${REPEATED}`,
    switched:
        "The model provider's usage allowance ran out while this turn was running, which stopped it, and it has been sent again on a different account, which starts a fresh session. The conversation so far has been carried across above, including the part of the request that was already completed, and the sandbox has measured where the work actually stands (the files changed on this branch, what was verified, what the checklist still holds) in the note headed 'Where the work stands': trust that note over anything recalled, then continue from that point instead of starting over.",
    // The two cold-cache hand-offs a person can pick (schemas/providers/handoff.ts) besides carrying the session whole.
    trimmed: `The model provider's usage allowance ran out while this conversation was running, and this turn has been sent again in a copy of the same session, to save re-reading it: every message and tool call is still here, but the output of older tool calls has been cleared (each says so where it was). Run a command or read a file again if you need what it returned. ${REPEATED}`,
    summarized:
        "The model provider's usage allowance ran out while this conversation was running, and this turn has been sent again in a fresh session, to save re-reading the old one. A summary of the conversation so far is in the note headed 'Summary of the conversation so far', the most recent part of it is carried across above, and the sandbox has measured where the work actually stands in the note headed 'Where the work stands': trust that note over the summary where they differ, then continue from that point instead of starting over.",
    // `carried` switches account but keeps the session, so REPEATED stays true here, unlike `switched`.
    carried: `The model provider's usage allowance ran out while this turn was running, which stopped it, and it has been sent again on a different account of the same provider, in this same session: everything you knew is still here. ${REPEATED}`,
    refused:
        "The model provider refused the previous attempt at this request outright, because its usage allowance was spent: no part of the request below was read or acted on, and nothing has been done towards it. It has been sent again, and starts from the beginning. Where the sandbox has measured earlier work on this branch, it is in the note headed 'Where the work stands'.",
    // Turned away before the model saw a word (a memory hold, a dead credential, a model the plan lacks), with the
    // sandbox keeping the turn: nothing to continue from, so the request starts at its beginning.
    door: "The previous attempt at this request was turned away before any of it reached you: no part of the request below was read or acted on. It has now been sent, and starts from the beginning.",
    // The session outgrew the model's window, so the re-run opens fresh with the hand-off, as `switched` does.
    overflow:
        "This conversation's session grew larger than the model's context window can hold, which stopped this turn, and it has been sent again in a fresh session. The conversation so far has been carried across above, including the part of the request that was already completed, and the sandbox has measured where the work actually stands (the files changed on this branch, what was verified, what the checklist still holds) in the note headed 'Where the work stands': trust that note over anything recalled, then continue from that point instead of starting over. Keep this session small: read large files and long command output in parts rather than whole.",
    // The session held a kind of input the provider refuses, so the re-run opens fresh, as `overflow` does. The provider's
    // own words ride the tail (resumeNoteWith).
    inputRefused:
        "The model provider refused a kind of input this conversation's session held, which stopped this turn, and since every request carries the whole session, it has been sent again in a fresh one. The conversation so far has been carried across above, including the part of the request that was already completed, and the sandbox has measured where the work actually stands (the files changed on this branch, what was verified, what the checklist still holds) in the note headed 'Where the work stands': trust that note over anything recalled, then continue from that point instead of starting over.",
    // The provider's safety classifier stopped the turn partway, usually a false positive on ordinary work. Re-run in
    // the same session with the stopped response cut away, so the model sees none of it, on whichever model the press
    // named.
    flagged: `The model provider's safety classifier stopped the previous attempt at this request partway, and it has been sent again after the person looking at this conversation chose to go on. The stopped response has been removed from this session. ${REPEATED}`,
    // A person's Continue on a turn the sandbox kept nothing of (a Stop, a restart since): no request follows, since the
    // session already holds it, and nothing of the person's is recorded, since they wrote nothing.
    continued:
        "The previous turn in this conversation ended before it finished (it was stopped, or something cut it short, such as a sandbox restart), and the person looking at this conversation chose to carry on without writing anything new: continue the work from where the conversation left off. Anything they declined along the way stays declined.",
    // A turn parked on the user when the daemon died; what follows the note is their actual answer, not a repeat.
    answered:
        "The sandbox restarted while this conversation was waiting for the user to respond; it is back, and their response follows below: continue from where the session left off.",
} as const;

// The prompt a resume actually sends: the note (each carries its own account of what follows), then the original words.
export const withResumeNote = (prompt: string, note: string): string =>
    Object.values(RESUME_NOTES).some((known) => prompt.startsWith(known)) ? prompt : `${note}\n\n${prompt}`;

/**
 * A note with what this one re-run alone can say added in its own paragraph's tail: what the restart cost the turn (its
 * background commands, /tmp, why it happened). The note itself stays the prefix every reader recognises, so a prompt
 * stored before tails existed, and one with a tail, both read as the same re-run. A tail holds no blank line: the first
 * one ends the note.
 */
export const resumeNoteWith = (note: string, tail: string | undefined): string => {
    const said = tail?.replaceAll(/\n\s*\n/g, "\n").trim();
    return said === undefined || said === "" ? note : `${note} ${said}`;
};

export const CONTINUATION_NOTE = resumeNoteWith(RESUME_NOTES.continued, `If the sandbox restarted: ${RESTART_LOSSES}`);

// The user's own words inside a resumed prompt, note and explanation stripped. Returns the prompt unchanged when it
// isn't a resume, so any attach head can pass through it. A note standing alone (`continued`) leaves no words, and a
// note's tail (resumeNoteWith) goes with it, up to the blank line that ends it.
export const withoutResumeNote = (prompt: string): string => {
    const note = Object.values(RESUME_NOTES).find((known) => prompt.startsWith(known));
    if (note === undefined) {
        return prompt;
    }
    const rest = prompt.slice(note.length);
    if (rest.startsWith("\n\n")) {
        return rest.slice(2);
    }
    if (!rest.startsWith(" ")) {
        return rest;
    }
    const end = rest.indexOf("\n\n");
    return end === -1 ? "" : rest.slice(end + 2);
};

export type ResumeReason = keyof typeof RESUME_NOTES;

// How a resumed turn's interruption reads to a person: `notice` for the whole-turn re-runs, a muted line with the
// repeat dropped; `note` for the answered case, the user's real answer disclosed normally.
// A notice names its reason too, so the row it becomes can say it in the reader's language (sandbox-notice.ts).
export type ResumeDisclosure =
    | { readonly kind: "notice"; readonly text: string; readonly reason: ResumeNoticeReason }
    | { readonly kind: "note"; readonly note: TurnNote };

const notice = (reason: ResumeNoticeReason, text: string): ResumeDisclosure => ({ kind: "notice", text, reason });

const RESUME_DISCLOSURES: Record<ResumeReason, ResumeDisclosure> = {
    auth: notice("auth", "Sign-in renewed; picked up where it left off."),
    outage: notice("outage", "The provider came back; picked up where it left off."),
    offline: notice("offline", "The internet connection came back; picked up where it left off."),
    // Says what a restart costs a turn, since the turn re-runs as if nothing changed and finds its servers gone.
    restart: notice("restart", "Sandbox back; picked up where it left off. Its background jobs ended."),
    stopped: notice("stopped", "Sent again after the turn stopped short."),
    // Said as the owner would say it, as `restart` is: what ran out, that it came back by itself once there was room, and
    // what it lost on the way, in the words a person uses for what a turn leaves running.
    memory: notice("memory", "Sent again once memory freed up; its background jobs ended."),
    // None of these four auto-resumed, a person pressed Continue; `switched`/`carried` name the differing account.
    limit: notice("limit", "Sent again after the allowance ran out mid-turn."),
    switched: notice("switched", "Sent again on the switched account, in a fresh session."),
    carried: notice("carried", "Sent again on the switched account, same session."),
    trimmed: notice("trimmed", "Sent again after the allowance ran out, old tool output cleared."),
    summarized: notice("summarized", "Sent again after the allowance ran out, from a summary."),
    refused: notice("refused", "Sent again after the allowance refused it: nothing had run."),
    door: notice("door", "Sent again: the first attempt was turned away before anything ran."),
    overflow: notice("overflow", "Sent again in a fresh session: the last outgrew the context window."),
    inputRefused: notice("inputRefused", "Sent again in a fresh session: the last held input the provider refuses."),
    flagged: notice("flagged", "Sent again without the response the safeguards stopped."),
    continued: notice("continued", "Carried on from where the last turn stopped."),
    answered: { kind: "note", note: { title: "Picked back up after a sandbox restart", text: RESUME_NOTES.answered } },
};

/** The row a whole-turn re-run stands in for its repeated words with, wherever a reader restores one. */
export const resumeNoticeRow = (resume: Extract<ResumeDisclosure, { kind: "notice" }>): TranscriptRow => ({
    role: "notice",
    text: resume.text,
    noticeCode: noticeCode({ code: "resumed", params: { reason: resume.reason } }),
});

// What a stored prompt's resume note should be shown as; undefined when the prompt isn't a resume, so any reader can
// ask without checking first.
export const resumeDisclosure = (prompt: string): ResumeDisclosure | undefined => {
    const reason = (Object.keys(RESUME_NOTES) as ResumeReason[]).find((key) => prompt.startsWith(RESUME_NOTES[key]));
    return reason === undefined ? undefined : RESUME_DISCLOSURES[reason];
};
