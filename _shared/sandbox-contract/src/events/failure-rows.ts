import type { AgentEvent } from "./agent-events.js";
import { type FailureSaid, type NoticeCode, noticeCode } from "./sandbox-notice.js";
import type { TranscriptRow } from "./transcript.js";
import { anotherModelClears, trialSpentCode, turnedAwayCode } from "../policy/failure-codes.js";

/* EVERY ROW A FAILURE LEAVES, in one place: the fold's one way from an `error` frame to a notice. Each row is coded,
   whatever the frame carried, so no reader ever has to guess from a row's words whether it is a failure, or what kind:
   a failure nobody named is `failed` with no `error`, the unclassified kind, never bare text (2026-10-20: a week of
   transcripts held 105 failure rows written as bare provider words, a spent allowance's among them, against 34 coded). */

type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;
type FailureRow = TranscriptRow & { readonly noticeCode: NoticeCode };

// A failure's own sentence, its code and who worded it, which every failure row carries ahead of the clause it adds.
const failureOf = (event: ErrorFrame): FailureSaid => ({ message: event.message, error: event.code, own: event.own === true ? true : undefined });

const failedRow = (event: ErrorFrame): FailureRow => ({
    role: "notice",
    text: event.message,
    noticeCode: noticeCode({ code: "failed", params: failureOf(event) }),
});

// The row a refusal that ran nothing leaves when the conversation's queue holds the words (heldRow). A turn somebody typed
// is held in its conversation's queue for another press; a turn that started itself (an automation, a loop, a watch wake)
// has no typed message and nobody watching, so promising a resend there names a composer the reader is not looking at. A
// turn like that the sandbox itself kept is no such row: heldRow says it is held, and offers to send it.
// Neither version promises a retry: whether one comes is the scheduler's decision, not this row's to state.
const undeliveredRow = (said: FailureSaid, unattended: boolean): FailureRow => ({
    role: "notice",
    text: unattended
        ? `${said.message} Nothing ran; this run started on its own.`
        : `${said.message} Not delivered: held for you to send again.`,
    noticeCode: noticeCode({ code: "undelivered", params: { ...said, unattended: unattended || undefined } }),
});

// The row the same refusal leaves once the turn had already run: a trial spent, or a model refused, on a later step. The
// message was read and acted on, so it is neither undelivered nor held (turn-runs keeps only a turn turned away at the
// door), and saying so invited a resend of something that had already changed files (onboarding review 2026-10-18,
// F07). What it did stays in the conversation's copy; the press, when another model gets past the refusal, carries on there.
// A spent free trial says only its own sentence: its press connects a model of the reader's own, and the clause on
// changes kept only buried that.
const stoppedPartwayText = (said: FailureSaid, switchModel: boolean): string => {
    if (trialSpentCode(said.error)) {
        return said.message;
    }
    return switchModel
        ? `${said.message} Stopped partway, changes kept: continue on another account or model.`
        : `${said.message} Stopped partway, changes kept: send a message to go on.`;
};

const stoppedPartwayRow = (said: FailureSaid, switchModel: boolean): FailureRow => {
    const row: FailureRow = {
        role: "notice",
        text: stoppedPartwayText(said, switchModel),
        noticeCode: noticeCode({ code: "stoppedPartway", params: { ...said, switchModel: switchModel || undefined } }),
    };
    if (switchModel) {
        row.noticeAction = "switchModel";
    }
    return row;
};

// The press a memory hold offers: the raise rides along only when the hold carried a ceiling to size it by, since a
// stall names none and raising one would not clear it.
const memoryPress = (event: ErrorFrame): "sendAnyway" | "sandboxMemory" => (event.memory === undefined ? "sendAnyway" : "sandboxMemory");

// A memory hold is asked once: a person who lets it go has been told, so the next send always runs, however memory moved
// in between (the sandbox's turn-facts.ts admitTurn). A turn the sandbox started itself (a fix press, a peer's message, an
// approved action, a re-run) was never in a composer: its message stays above, and the press asks the sandbox to run the
// turn it kept rather than sending a queue that holds nothing. So for one nobody watches too, as long as the sandbox kept
// it (`held`); one it did not is over.
const heldRow = (event: ErrorFrame): FailureRow => {
    const unattended = event.unattended === true;
    const memory = event.code === "sandbox-memory-low";
    const said = failureOf(event);
    if (event.held !== undefined) {
        return {
            role: "notice",
            text: memory
                ? `${event.message} Nothing ran; send the message above anyway to start it.`
                : `${event.message} Nothing ran; the message above is kept to send again.`,
            noticeAction: memory ? memoryPress(event) : "sendAgain",
            sandboxHeld: true,
            noticeCode: noticeCode({ code: "kept", params: { ...said, memory: memory || undefined } }),
        };
    }
    if (!memory || unattended) {
        return undeliveredRow(said, unattended);
    }
    return {
        role: "notice",
        text: `${event.message} Message held: send again to start anyway.`,
        noticeAction: memoryPress(event),
        noticeCode: noticeCode({ code: "memoryHeld", params: said }),
    };
};

// What an armed credential renewal promises, and what its row says instead once a later failure in the same run took
// that promise back (TranscriptFold.withdrawRenewal).
export const RENEWING = "Renewing the credential; the turn continues by itself.";
export const RENEWAL_WITHDRAWN = "The renewal didn't resume the turn: press Continue to pick it up.";

// What a laddered wall's automatic re-runs are doing, said on the failure's own row so the count stays in the record.
const retryClause = (event: ErrorFrame): { text: string; code: NoticeCode } | undefined => {
    const { retries } = event;
    if (retries === undefined) {
        return undefined;
    }
    const said = failureOf(event);
    if (event.autoResume === "scheduled") {
        return {
            text: `Retrying: attempt ${retries.made + 1} of ${retries.max}.`,
            code: noticeCode({ code: "retrying", params: { ...said, attempt: retries.made + 1, of: retries.max } }),
        };
    }
    return retries.made >= retries.max
        ? {
              text: `Retried ${retries.made} of ${retries.max} times; no more retries.`,
              code: noticeCode({ code: "retried", params: { ...said, made: retries.made, of: retries.max } }),
          }
        : undefined;
};

/** The row a turn-ending failure leaves: its own sentence plus one clause on what happens next, coded whatever it was.
 *  The live wait itself is drawn by the chat, not stored here. `ran`: an assistant row stands, so a door refusal stopped
 *  the turn partway. */
export const errorRow = (event: ErrorFrame, ran: boolean): FailureRow => {
    const { message, code } = event;
    const said = failureOf(event);
    if (event.offline === true) {
        const press = event.autoResume !== "scheduled";
        return {
            role: "notice",
            text: press ? `${message} Not retrying; the turn waits here.` : `${message} Continues by itself once it is back.`,
            noticeCode: noticeCode({ code: "offlineWaiting", params: { ...said, press: press || undefined } }),
        };
    }
    if (code === "provider-outage") {
        const retry = retryClause(event);
        return retry === undefined
            ? {
                  role: "notice",
                  text: `${message} Not retrying; the turn waits here.`,
                  noticeCode: noticeCode({ code: "outageWaiting", params: said }),
              }
            : { role: "notice", text: `${message} ${retry.text}`, noticeCode: retry.code };
    }
    if (code === "claude-token-refused") {
        return event.autoResume === "scheduled"
            ? {
                  role: "notice",
                  text: `${message} ${RENEWING}`,
                  noticeWait: "credentialRenewal",
                  noticeCode: noticeCode({ code: "renewing", params: said }),
              }
            : {
                  role: "notice",
                  text: `${message} Reconnect the account to continue.`,
                  noticeCode: noticeCode({ code: "reconnect", params: said }),
              };
    }
    if (!turnedAwayCode(code)) {
        const retry = retryClause(event);
        return retry === undefined ? failedRow(event) : { role: "notice", text: `${message} ${retry.text}`, noticeCode: retry.code };
    }
    return ran && event.held === undefined ? stoppedPartwayRow(said, anotherModelClears(code)) : heldRow(event);
};
