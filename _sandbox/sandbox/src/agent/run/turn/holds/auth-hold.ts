import type { Services } from "../../../../composition.js";
import type { BeginRefusal } from "../../../../conversations/actor/conversation-decide.js";
import type { HeldRecord } from "../../../../conversations/actor/conversation-state.js";
import type { StartedRun } from "../../../../seams/turn-starter.js";
import type { DueAt } from "../../../../workload/nudged-pass.js";
import { replaceRejectedToken } from "../../../providers/claude/claude-credentials.js";

// A turn whose Claude credential was refused, held for the daemon's own remedy (turn-resume.ts walks it on every pass):
// the token re-minted, and the turn re-run on it. On no policy, since it spends nothing the reader answers for.

// How long a request may promise a re-mint before the pass says none is coming, counted from when the refused run was
// over (runAuthHold), never while it still holds the conversation.
const AUTH_RESUME_DEADLINE_MS = 60_000;

// How soon a re-mint the pass could not finish (a throw, a conversation still busy) is tried again: nothing announces
// that it may now succeed, so it is asked on this beat, the pass's old one, until the deadline above gives it up.
const AUTH_RETRY_MS = 5_000;

// Both name the fix (reconnect) rather than the mechanism, for a sign-in that could not be renewed.
const AUTH_GAVE_UP = "The Claude sign-in this turn ran on could not be renewed in time: reconnect the account, then send again.";
const AUTH_DEAD = "The Claude sign-in this turn ran on could not be renewed: reconnect the account, then send again.";
// A sign-in that renewed fine, its re-run refused by a conversation that stayed busy: nothing to reconnect.
const AUTH_RENEWED_GAVE_UP =
    "The Claude sign-in this turn ran on was renewed, but the conversation stayed busy, so the turn was not sent again: send again to carry on.";

// What the pass has learned of one refused credential's hold: when it first found the refused run over, which its
// minute counts from, and whether a re-mint renewed the sign-in, which a give-up then says rather than "reconnect".
interface AuthWatch {
    readonly openedAt: number;
    renewed: boolean;
}

/** What the resume pass keeps of every refused credential's hold, by record, for as long as that very record is held. */
export type AuthWatches = WeakMap<HeldRecord, AuthWatch>;

/** What the pass hands an auth hold: its own re-run of a held turn, and its give-up with the card's words. */
export interface AuthHoldWays {
    readonly rerun: (held: HeldRecord) => Promise<StartedRun | BeginRefusal>;
    readonly giveUp: (reason: string) => Promise<void>;
}

// Whether the conversation still holds the very record the pass read: every change to a hold makes a new record, so a
// different one is a hold replaced, re-pointed or fired since, which the next pass judges as it stands. Asked right
// before acting, with no await in between, where an act other than a fire (a drop, a give-up) would land on it.
export const stillHeld = (services: Pick<Services, "conversations">, held: HeldRecord): boolean =>
    services.conversations.state(held.input.conversationId)?.resume.held === held;

// `retry` keeps the hold: a throw never asked the question, and a turn still unwinding cannot yet be told the answer.
// `renewed` keeps it too: the sign-in renewed, and its re-run was refused by a conversation still busy.
const remintAndRerun = async (services: Services, held: HeldRecord, ways: AuthHoldWays): Promise<"done" | "retry" | "renewed"> => {
    const { remint } = held;
    if (remint === undefined) {
        return "done";
    }
    let replacement: string | undefined;
    try {
        replacement = await replaceRejectedToken(services.claudeStore, remint.account, remint.refusedToken);
    } catch (error) {
        services.logger.warn({ err: error, account: remint.account }, "auth auto-resume could not re-mint the refused token");
        return "retry";
    }
    // Nothing new to run: the credential is revoked, or re-mint handed back the very token that was just refused.
    if (replacement === undefined || replacement === remint.refusedToken) {
        const settled = await services.conversations.send(held.input.conversationId, { kind: "resume-abandoned", reason: AUTH_DEAD }).settled;
        return settled ? "done" : "retry";
    }
    return (await ways.rerun(held)) === "busy" ? "renewed" : "done";
};

// One re-mint in flight per conversation, so a slow one isn't refired by the next pass underneath itself.
const fireAuthResume = async (services: Services, held: HeldRecord, watch: AuthWatch, ways: AuthHoldWays): Promise<void> => {
    const { conversationId } = held.input;
    if (services.conversations.state(conversationId)?.resume.authFiring === true || !stillHeld(services, held)) {
        return;
    }
    services.conversations.send(conversationId, { kind: "auth-firing", firing: true });
    try {
        const outcome = await remintAndRerun(services, held, ways);
        watch.renewed ||= outcome === "renewed";
        if (outcome === "done") {
            services.conversations.send(conversationId, { kind: "resume-dropped" });
        }
    } finally {
        services.conversations.send(conversationId, { kind: "auth-firing", firing: false });
    }
};

/* A REFUSED CREDENTIAL'S MINUTE STARTS ONCE ITS RUN IS OVER. A runner's turn refused its borrowed token is held here the
   moment the runner's frame says so (runners/held-turns/remote-failure.ts), while that run still holds the conversation:
   every re-run the pass fired was refused "busy", every five seconds, until the minute counted from the refusal ran out
   and the turn was given up with "reconnect the account" for a sign-in that had renewed at the first try; the runner's
   turn ended fifteen minutes later (2026-12-08, sub-noodle-tkpu and three siblings on omen, each after hours of work).
   So while the refused run is still open nothing is re-minted and nothing is given up: its settle nudges the pass
   (resume-nudges.ts, `run.settled`), the minute runs from the first pass that finds it over, and the deadline is still
   asked before the in-flight gate, since a wedged attempt is exactly what it must catch. */
export const runAuthHold = async (
    services: Services,
    conversationId: string,
    held: HeldRecord,
    now: number,
    pass: { readonly auth: AuthWatches; readonly due: DueAt },
    ways: AuthHoldWays,
): Promise<void> => {
    if (held.fired || services.conversations.state(conversationId)?.phase.kind === "running") {
        return;
    }
    const watch = pass.auth.get(held) ?? { openedAt: now, renewed: false };
    pass.auth.set(held, watch);
    const deadline = watch.openedAt + AUTH_RESUME_DEADLINE_MS;
    if (now > deadline) {
        await ways.giveUp(watch.renewed ? AUTH_RENEWED_GAVE_UP : AUTH_GAVE_UP);
        return;
    }
    pass.due(Math.min(now + AUTH_RETRY_MS, deadline + 1));
    await fireAuthResume(services, held, watch, ways);
};
