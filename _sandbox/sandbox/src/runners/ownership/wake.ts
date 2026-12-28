import { randomUUID } from "node:crypto";
import { keyedLock } from "@intentic/base/async";
import { type RunnerWakeAnswer, RunnerWakeAnswerSchema, runnerWakeUrl } from "@intentic/sandbox-contract/protocol/doors/runner-wake";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { Said, TurnStarter, Unsaid } from "../../seams/turn-starter.js";
import { askParent, ParentAnswered } from "../runner-credentials.js";
import type { RunnerIdentity } from "../runner-identity.js";
import { createWakeQueue, type NamedWake, type WakeQueue, type WakeQueueDeps } from "./wake-queue.js";

/* A RUNNER STARTS NO TURN OF ITS OWN. Its sandbox arms watches and runs background jobs for the turns its parent
   dispatched, and when one of those fired it woke the conversation on the runner: a turn the parent never heard of
   (2026-11-11, guitar-fm9e). The parent's card kept reading "resuming", messages for the conversation were held there
   instead of reaching the turn running on the runner, and when that turn finished nothing synced its work back, so it
   could never land. Now every word the runner's sandbox has for such a conversation goes to the parent, which says it as
   its own wake: the turn it starts is dispatched to the runner from the parent like any other, followed, synced back and
   landed there (the parent's door is wake.routes.ts). A conversation the parent did not dispatch to this runner (none, today) stays the runner's own.
   A PARENT THAT DOES NOT ANSWER IS WAITED FOR (2026-12-28). Until then its silence delivered the wake here, which is the
   very turn above. The turn still running here takes the words where it can, since that starts nothing; otherwise they
   wait on disk for the parent (wake-queue.ts). */

// What became of handing one wake over.
type HandedOver =
    | { readonly kind: "said"; readonly said: MessageReceipt | Unsaid }
    // The runner's own to deliver: no conversation of the parent's, or a parent from before the door.
    | { readonly kind: "own" }
    // `asked`: it went out and no answer came, so the parent may have taken it all the same.
    | { readonly kind: "silent"; readonly asked: boolean; readonly error: unknown };

const MOVED: Unsaid = { why: "The sandbox this runner works for runs that conversation somewhere else now, so nothing was said here." };

// Statuses a proxy, a restarting daemon or a busy one answers with, none of them the wake door's own word on the wake;
// a refused token among them, since a parent that cannot read its enrollments refuses every one.
const passing = (status: number): boolean => status >= 500 || status === 401 || status === 403 || status === 408 || status === 429;

const answerOf = (answer: RunnerWakeAnswer): HandedOver => {
    if (answer.forwarded) {
        return { kind: "said", said: answer.said };
    }
    return answer.elsewhere === true ? { kind: "said", said: MOVED } : { kind: "own" };
};

const handOver = async (identity: RunnerIdentity, wake: NamedWake): Promise<HandedOver> => {
    try {
        return answerOf(RunnerWakeAnswerSchema.parse(await askParent(identity, runnerWakeUrl(identity.parentUrl), wake)));
    } catch (error) {
        if (!(error instanceof ParentAnswered)) {
            return { kind: "silent", asked: error instanceof Error && error.name === "TimeoutError", error };
        }
        if (passing(error.status)) {
            return { kind: "silent", asked: false, error };
        }
        return error.status === 404 ? { kind: "own" } : { kind: "said", said: { invalid: `The sandbox this runner works for refused the wake: ${error.message}.` } };
    }
};

export interface ParentWakeDeps {
    readonly identity: RunnerIdentity;
    readonly historyRoot: string;
    // `steer` says words into the turn running here, and starts none; `say` with "here" is for a wake of this runner's own.
    readonly turns: Pick<TurnStarter, "steer" | "say">;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly retry?: WakeQueueDeps["retry"];
}

export interface ParentWake {
    /** Hands `said` to the parent, answered with what it did, or undefined to keep it here. */
    readonly wake: (said: Said) => Promise<MessageReceipt | Unsaid | undefined>;
    /** The wakes waiting for a parent that did not answer, kicked when its link comes back. */
    readonly queue: Pick<WakeQueue, "kick" | "stop">;
}

const wakeOf = ({ turn, voice, outside }: Said & { readonly voice: NamedWake["voice"] }): NamedWake => ({
    conversationId: turn.conversationId,
    prompt: turn.prompt,
    voice,
    ...opt("outside", outside),
    ...opt("errand", turn.errand),
    ...opt("source", turn.speaker?.kind === "sandbox" ? turn.speaker.source : undefined),
    // Named here where its sender did not, so the parent knows one it is handed again.
    messageId: turn.messageId ?? randomUUID(),
});

// A wake that waited and turned out to be this runner's own, as `say` takes one.
const saidOf = ({ conversationId, prompt, voice, outside, errand, source, messageId }: NamedWake): Said => ({
    voice,
    ...opt("outside", outside),
    turn: { conversationId, prompt, messageId, ...opt("errand", errand), ...opt("speaker", voice === "sandbox" ? { kind: "sandbox" as const, ...opt("source", source) } : undefined) },
});

/** The runner's side of the wake door, and the queue behind it. */
export const parentWake = ({ identity, historyRoot, turns, logger, retry }: ParentWakeDeps): ParentWake => {
    // One at a time per conversation, so words that found the parent silent go ahead of those said after them.
    const inTurn = keyedLock<string>();

    const heard = (wake: NamedWake, said: MessageReceipt | Unsaid): void =>
        logger.info({ conversationId: wake.conversationId, said: "delivered" in said ? said.delivered : said }, "runner: wake handed to the parent");

    const queue = createWakeQueue({
        historyRoot,
        logger,
        ...opt("retry", retry),
        deliver: async (wake) => {
            const handed = await handOver(identity, wake);
            if (handed.kind === "silent") {
                return false;
            }
            heard(wake, handed.kind === "said" ? handed.said : await turns.say(saidOf(wake), "here"));
            return true;
        },
    });

    // Into the turn running here, which starts nothing the parent would not hear of; undefined where none takes it.
    const intoLive = async (wake: NamedWake): Promise<MessageReceipt | undefined> => {
        const { conversationId, prompt: text, voice, outside, errand, messageId } = wake;
        const taken = await turns.steer(conversationId, { text, voice, messageId, ...opt("outside", outside), ...opt("errand", errand) });
        return taken === true ? { delivered: "steered" } : undefined;
    };

    const handOrWait = async (wake: NamedWake): Promise<MessageReceipt | Unsaid | undefined> => {
        if (!(await queue.holds(wake.conversationId))) {
            const handed = await handOver(identity, wake);
            if (handed.kind === "own") {
                return undefined;
            }
            if (handed.kind === "said") {
                heard(wake, handed.said);
                return handed.said;
            }
            logger.warn({ err: handed.error, conversationId: wake.conversationId }, "runner: the parent did not answer a wake");
            // Words the parent may have taken are left to it: said here as well, the turn would read them twice.
            const live = handed.asked ? undefined : await intoLive(wake);
            if (live !== undefined) {
                return live;
            }
        }
        await queue.file(wake);
        return { delivered: "queued" };
    };

    return {
        queue,
        wake: async (said) => {
            const { voice } = said;
            // A person's words reach a runner only through its parent, which already said them.
            if (voice !== "sandbox" && voice !== "agent") {
                return undefined;
            }
            const wake = wakeOf({ ...said, voice });
            return await inTurn(wake.conversationId, () => handOrWait(wake));
        },
    };
};
