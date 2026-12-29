import { assistantWakePrompt, watchWakePrompt } from "@intentic/sandbox-contract/events/watch-wake";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../composition.js";
import { conversationProfile } from "../../conversations/registry/agents-store.js";
import type { Unsaid } from "../../seams/turn-starter.js";
import { deliverWake } from "../../seams/wake-delivery.js";
import { automationFired } from "../../push/notifications.js";
import type { AutomationRecord } from "../automations-store.js";
import { conditionLabel, sinceLabel } from "./watch-condition.js";
import { automationAudience } from "../../push/push-audience.js";

// Where a passing check goes when it is not a new agent (AutomationTargetSchema): back into a conversation that is
// already there, to one person's assistant (assistant-target.ts), or to the owner's phone with no model at all. What a
// watch says when it reaches its end date is automation-end.ts.

// `carried`: nothing failed, the target took it later rather than now (an extension's backend that was down).
export type TargetOutcome =
    | { readonly ok: true; readonly conversationId?: string; readonly detail?: string; readonly carried?: true }
    | { readonly ok: false; readonly error: string };

// What a fire hands the conversation it wakes: the event that woke it and what its check saw, each sealed already where it
// came from outside, and which outside world that was.
export interface Observed {
    readonly text?: string;
    readonly outside?: string;
}

// What a conversation-bound wake reads: the same notice a condition watch's wake is (watch-wake.ts), so the conversation
// draws it as the watch it is and the model reads it the way it reads every watch, then the automation's own words on
// what to do now. A person's assistant is told the same without the watch, which it never armed. `outcome` is `met` for a
// fire and `timeout` for an end date reached.
export const conversationWake = async (services: Services, automation: AutomationRecord, outcome: "met" | "timeout", observed: string | undefined): Promise<string> => {
    const now = Date.now();
    // A person's assistant did not set this up: somebody pointed it at them, so it is told of no watch of its own.
    const assistant = automation.target?.kind === "assistant";
    const seen = {
        outcome,
        note: automation.note ?? automation.id,
        elapsed: sinceLabel(now - (automation.watch?.armedAt ?? now)),
        output: observed ?? "",
    };
    const notice = assistant
        ? assistantWakePrompt(seen)
        : watchWakePrompt({
              ...seen,
              id: automation.id,
              command: (await conditionLabel(services, automation)) ?? "(no check: it fires on its trigger alone)",
              exitCode: outcome === "met" ? 0 : undefined,
          });
    const standing =
        outcome === "timeout"
            ? `This came from the automation \`${automation.id}\`, which has reached its end date and is now switched off.`
            : automation.until === "first-fire"
              ? `This came from the automation \`${automation.id}\`, which has now switched itself off: it was waiting for this one thing.`
              : `This came from the automation \`${automation.id}\`, which stays on and will wake this conversation again the next time it fires.`;
    const words = assistant ? "What it asks of you" : "What you asked to be told when this happened";
    return `${notice}\n\n${standing}\n\n${words}:\n${automation.prompt}`;
};

/** Where a wake went, from the receipt the one door for sandbox-spoken words answers with. */
export const wakeMessage = (receipt: MessageReceipt | Unsaid, conversationId: string): TargetOutcome => {
    if ("invalid" in receipt) {
        return { ok: false, error: `The wake could not be delivered: ${receipt.invalid}` };
    }
    if ("why" in receipt) {
        return { ok: false, error: `The conversation took nothing: ${receipt.why}` };
    }
    return { ok: true, conversationId, detail: `Woke ${conversationId} (${receipt.delivered}).` };
};

// Continues the named conversation on its own model and routing, through the one door every sandbox-spoken wake takes:
// said into its live turn, a turn of its own when it is idle, queued behind a busy one. `fire` names this one fire:
// admission answers a message id it has seen with the first delivery's receipt and delivers nothing, so two fires must
// never share one (two held wakes approved together are two fires, though both read the same record).
export const continueConversation = async (
    services: Services,
    automation: AutomationRecord,
    conversationId: string,
    outcome: "met" | "timeout",
    observed: Observed,
    fire: string,
): Promise<TargetOutcome> => {
    const entry = services.agents.entry(conversationId);
    if (entry === undefined) {
        return {
            ok: false,
            error: `The conversation ${conversationId} this automation continues no longer exists. Point it at another one, or at a new agent.`,
        };
    }
    /* REOPENED, NOT REFUSED (2026-11-10). Somebody pointed this automation at this conversation, so its fire is their
       say-so booked ahead, the way a person's scheduled message is, and it reopens an archived conversation as their
       words would (turn-admission.ts). Refused instead, a first-fire watch had already retired and its one wake was lost:
       omen-back-on-releases fired on 2026-10-17 into merry-spruce-t7jg, which the one-day retention had archived, so
       omen kept a from-source agent that took no releases, and four weeks of fixes to its keeper and ic never reached it. */
    if (services.conversations.archived(conversationId)) {
        await services.agents.clearArchived([conversationId]);
    }
    const receipt = await deliverWake(
        { turns: services.turns },
        {
            conversationId,
            prompt: await conversationWake(services, automation, outcome, observed.text),
            voice: "sandbox",
            source: `automation:${automation.id}`,
            // One per fire, so a delivery repeated for the same fire is met with the first one's receipt.
            messageId: `automation-${automation.id}-${outcome}-${fire}`,
            ...(observed.outside === undefined ? {} : { outside: observed.outside }),
            profile: conversationProfile(entry),
        },
    );
    return wakeMessage(receipt, conversationId);
};

// No model: the phone of whoever made it hears what the check saw, and the run's history keeps it. `notify` rather than
// `notifyIfAway`, because this push is the whole of what the automation does; there is no card to see instead.
export const notifyOwner = async (services: Services, automation: AutomationRecord, value: string | undefined): Promise<TargetOutcome> => {
    const delivery = await services.pushSender.notify(automationFired(automation, value), automationAudience((id) => services.agents.entry(id), automation.createdBy));
    const saw = value === undefined || value === "" ? "" : `Saw: ${value.split("\n")[0]?.slice(0, 300) ?? ""}. `;
    return {
        ok: true,
        detail: `${saw}${delivery.delivered === 0 ? "No device is subscribed to notifications, so nobody was told: turn them on in Settings." : `Told ${delivery.delivered} ${delivery.delivered === 1 ? "device" : "devices"}.`}`,
    };
};

// Which outside world a wake's words came from, for the guard layer: the listener's provider, else a check that read
// outside the sandbox when its words are in the prompt; other triggers set nothing.
export const outsideWakeOf = (automation: AutomationRecord, outside: string | undefined, observed: string | undefined): string | undefined => {
    if (automation.trigger.kind === "listener") {
        return automation.trigger.provider;
    }
    return observed === undefined ? undefined : outside;
};
