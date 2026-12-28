import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AutomationTarget } from "@intentic/sandbox-contract/schemas/automations";
import { personActor } from "../../auth/actor.js";
import type { Caller } from "../../auth/auth.js";
import { rosterReader } from "../../auth/members/member-caller.js";
import type { Services } from "../../composition.js";
import { homeOpening, LOOPBACK_OWNER } from "../../conversations/home/home-conversation.js";
import { withOpeningSeal } from "../../conversations/seal/seal-birth.js";
import { opt } from "../../opt.js";
import type { AutomationRecord } from "../automations-store.js";
import { pinFields, wakePin } from "../fire/wake-model.js";
import { continueConversation, conversationWake, type Observed, type TargetOutcome, wakeMessage } from "./fire-targets.js";

// An automation whose fire goes to one person's assistant (AutomationTargetSchema `assistant`): the conversation they keep
// with this sandbox (conversations/home/). It is theirs, so what the fire says there is latched to them exactly as their
// own words would be: their access, their fence, their privacy. What it answers reaches their devices as its words
// (push/news-push.ts).

type Roster = Pick<Services, "auth" | "ownerEmail" | "members">;

/** The person whose assistant this is, as the roster has them now; undefined for one with no access here, or none to agents. */
export const assistantOwner = async (services: Roster, member: string): Promise<Caller | undefined> => {
    // A loopback daemon signs nobody in: whoever opens it is its owner, and there is one assistant.
    if (services.auth === undefined) {
        return { email: LOOPBACK_OWNER, tier: "owner" };
    }
    const caller = (await rosterReader(() => services)()).callerOf(member);
    return caller === undefined || caller.agents === "off" || caller.agents === "chat" ? undefined : caller;
};

// The first words of an assistant nobody has spoken to yet: opened as its person opening it would (home-conversation.ts),
// on the model this automation's agents run on, since they have picked none.
const openAssistant = async (
    services: Services,
    automation: AutomationRecord,
    owner: Caller,
    prompt: string,
    observed: Observed,
    messageId: string,
): Promise<TargetOutcome> => {
    const conversationId = homeConversationId(owner.email);
    const pin = await wakePin(services, automation);
    if (pin === undefined) {
        return { ok: false, error: `${owner.email} has not opened their assistant yet, and no model is set for this automation to open it on: put its job on a rung in Sandbox ▸ Agent ▸ Jobs.` };
    }
    // Nobody presents a credential here: the fire speaks for a person the roster vouches for.
    const person = { ...owner, methods: [] };
    const context = { actor: personActor(person), identity: person };
    const opening = await withOpeningSeal(services, context, conversationId, homeOpening(services, context, { conversationId, isolated: true }), undefined);
    const receipt = await services.turns.say({
        voice: "sandbox",
        ...opt("outside", observed.outside),
        turn: {
            ...pinFields(pin),
            ...opening,
            conversationId,
            prompt,
            messageId,
            isolated: true,
            speaker: { kind: "sandbox", source: `automation:${automation.id}` },
            // Whose the conversation is and whose word it acts on, which nobody but them could have opened it to set.
            ...opt("owner", services.auth === undefined ? undefined : { email: owner.email }),
            ...opt("areas", owner.areas),
        },
    });
    return wakeMessage(receipt, conversationId);
};

/** Tells one person's assistant what a fire saw, opening it where they never have. */
const wakeAssistant = async (
    services: Services,
    automation: AutomationRecord,
    member: string,
    outcome: "met" | "timeout",
    observed: Observed,
    fire: string,
): Promise<TargetOutcome> => {
    const owner = await assistantOwner(services, member);
    if (owner === undefined) {
        return { ok: false, error: `${member} has no assistant here any more: their access was removed or no longer runs agents.` };
    }
    const conversationId = homeConversationId(owner.email);
    if (services.agents.entry(conversationId) !== undefined) {
        return continueConversation(services, automation, conversationId, outcome, observed, fire);
    }
    const prompt = await conversationWake(services, automation, outcome, observed.text);
    return openAssistant(services, automation, owner, prompt, observed, `automation-${automation.id}-${outcome}-${fire}`);
};

/** Wakes the conversation a fire is pointed at, named by its id or by whose assistant it is. */
export const tellConversation = (
    services: Services,
    automation: AutomationRecord,
    target: Extract<AutomationTarget, { kind: "conversation" | "assistant" }>,
    outcome: "met" | "timeout",
    observed: Observed,
    fire: string,
): Promise<TargetOutcome> =>
    target.kind === "assistant"
        ? wakeAssistant(services, automation, target.member, outcome, observed, fire)
        : continueConversation(services, automation, target.conversationId, outcome, observed, fire);
