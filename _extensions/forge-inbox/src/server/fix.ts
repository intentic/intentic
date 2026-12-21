import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller } from "@intentic/extension-api";
import { clipTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import { planFixAttempt } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import type { FixRequest, Item } from "../wire.js";
import { type BriefContext, briefOf, hostName, nudgeOf, titleOf } from "./brief.js";
import type { AgentRun, ForgeDaemon, ForgeItem } from "./daemon.js";
import { fixBase } from "./snapshot.js";

/* PUTTING AN AGENT ON AN ITEM: Fix with agent on an issue, Review with agent on a pull request. One item, many attempts,
   one live answer, on the contract's own plan (state/fix-attempt-plan.ts) as Product health and the Pipelines board do
   it, so a second press continues the attempt in play rather than opening a rival, and "Start over" files the last one
   away first. The turn runs as whoever pressed (`asCaller`), held to their access, in an isolated worktree, as this
   extension's `forge-fix` job, and marked as carrying outside words: whoever can open an issue wrote part of the brief.
   The backend presses it too, with no caller, for the items auto.ts names: that turn runs as the extension. */

// The job its turns run as, this extension's own (`contributes.modelRoles`).
export const FORGE_FIX = `forge-fix`;

export type FixOutcome =
    | { readonly kind: `started`; readonly conversationId: string; readonly attempt: number }
    // The latest attempt is still in play, or a turn took the conversation between the plan and the start.
    | { readonly kind: `busy`; readonly conversationId: string; readonly reason: string };

// The earlier attempt would not be filed away, or the daemon refused the start; carries its reason.
class FixRefused extends Error {}

export type FixDaemon = Pick<ForgeDaemon, `roster` | `archivedIds` | `say` | `stop` | `archive`>;

export interface FixContext extends BriefContext {
    readonly caller?: ExtensionCaller | undefined;
    // The item whole, as the forge holds it now: its description and comments ride the brief.
    readonly detail: ForgeItem | undefined;
}

// What the plan's opening says: a continued attempt the nudge under the title it has, one turned away the whole brief
// under the title it has, a fresh one the whole brief under a title numbered past attempt 1.
const openingOf = (kind: `new` | `continue` | `resend` | `start-over`, attempt: number, item: Item, ctx: FixContext): Pick<AgentRun, `prompt` | `title`> => {
    if (kind === `continue`) {
        return { prompt: nudgeOf(item) };
    }
    if (kind === `resend`) {
        return { prompt: briefOf(item, ctx.detail, ctx) };
    }
    return { prompt: briefOf(item, ctx.detail, ctx), title: clipTitle(attempt > 1 ? `${titleOf(item)} (attempt ${attempt})` : titleOf(item)) };
};

const turnOf = (request: FixRequest, item: Item, conversationId: string, opening: Pick<AgentRun, `prompt` | `title`>): AgentRun => {
    const turn: AgentRun = { ...request.pick, ...opening, conversationId, isolated: true, job: FORGE_FIX, outsideWake: hostName(item) };
    if (request.sendAt !== undefined) {
        turn.sendAt = request.sendAt;
    }
    if (request.sendAtReopen === true) {
        turn.sendAtReopen = true;
    }
    return turn;
};

/** Starts, continues or declines an attempt at an item. */
export const startItemAgent = async (daemon: FixDaemon, item: Item, request: FixRequest, ctx: FixContext): Promise<FixOutcome> => {
    const roster = await daemon.roster();
    const known = [...roster.map((agent) => agent.id), ...(await daemon.archivedIds())];
    const plan = planFixAttempt(fixBase(item.id), roster, known, request.mode);
    if (plan.kind === `busy`) {
        return { kind: `busy`, conversationId: plan.conversationId, reason: plan.stance.hint };
    }
    if (plan.kind === `start-over`) {
        if (plan.stopFirst) {
            await daemon.stop(plan.retire);
        }
        const refused = await daemon.archive(plan.retire);
        if (refused !== undefined) {
            throw new FixRefused(`The earlier attempt could not be set aside: ${refused}`);
        }
    }
    const turn = turnOf(request, item, plan.conversationId, openingOf(plan.kind, plan.attempt, item, ctx));
    let delivered: string;
    try {
        delivered = (await daemon.say(turn, ctx.caller)).delivered;
    } catch (error) {
        throw new FixRefused(errorMessage(error));
    }
    if (delivered === `steered`) {
        return { kind: `busy`, conversationId: plan.conversationId, reason: `An agent is already working on this.` };
    }
    return { kind: `started`, conversationId: plan.conversationId, attempt: plan.attempt };
};
