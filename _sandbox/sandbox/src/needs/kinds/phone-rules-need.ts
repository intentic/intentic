import type { Need, NeedAsk } from "@intentic/sandbox-contract/schemas/needs";
import type { PhoneRulesNeed } from "@intentic/sandbox-contract/schemas/phone-rules";
import { PhoneRulesRefused } from "../../phones/rules/phone-refusal.js";
import type { PhoneRules } from "../../phones/rules/phone-rules.js";
import type { Answered, NeedKindHandler, Resolved } from "../need-kinds.js";

/* AN AGENT'S CHANGE TO WHAT A PHONE IS HELD TO, past what whoever manages the phone lets it make by itself
   (docs/architecture/phone-rules.md). The person talking to the agent is often the person the rules hold, so the card is
   answered by a manager alone, signed in, wherever the agent asked from: never by the person in the conversation, a
   machine credential or the owner's guardrails. A yes writes the rules the card showed, over the rules it showed them
   against and no others. */

export interface PhoneRulesNeedDeps {
    readonly phoneRules: Pick<PhoneRules, "propose" | "replaceRules">;
    // Whether everyone this conversation acts for may see the phone at all.
    readonly mayAsk: (conversationId: string, phone: string) => Promise<boolean>;
}

const unknownPhone = (phone: string): Resolved => ({ kind: "refused", code: "missing", message: `No phone here is called "${phone}".` });

const refusalOf = (error: unknown): string => {
    if (error instanceof PhoneRulesRefused) {
        return error.message;
    }
    throw error;
};

export const phoneRulesNeed = (deps: PhoneRulesNeedDeps): NeedKindHandler => {
    const subjectOf = (need: Need): PhoneRulesNeed | undefined => (need.subject.kind === "phone-rules" ? need.subject : undefined);

    const resolve = async (ask: NeedAsk, conversationId: string): Promise<Resolved> => {
        if (ask.kind !== "phone-rules") {
            return { kind: "refused", code: "invalid", message: "Not a phone's rules." };
        }
        if (!(await deps.mayAsk(conversationId, ask.phone))) {
            return unknownPhone(ask.phone);
        }
        const proposed = await deps.phoneRules.propose(ask.phone, ask.rules);
        if (proposed.outcome !== "ask") {
            return { kind: "met", message: proposed.outcome === "same" ? "Those are the phone's rules already." : "Made: it only tightens, which you may do. The phone is told now, or as it next connects." };
        }
        const { outcome: _ask, ...found } = proposed;
        return { kind: "raise", subject: { kind: "phone-rules", phone: ask.phone, rules: ask.rules, ...found }, title: `Change the rules on ${ask.phone}` };
    };

    return {
        resolve: (ask, { conversationId }) =>
            resolve(ask, conversationId).catch((error: unknown): Resolved => ({ kind: "refused", code: "invalid", message: `Nothing was asked: ${refusalOf(error)}` })),
        // Only an answer meets it: the same rules saved by hand meanwhile leave it refused as stale, and saying so.
        check: async () => undefined,
        answer: async (need, answer): Promise<Answered> => {
            const subject = subjectOf(need);
            if (subject === undefined || answer.kind !== "approve") {
                return { refused: "A change to a phone's rules is answered by approving it, or declined." };
            }
            try {
                await deps.phoneRules.replaceRules(subject.phone, subject.before, subject.rules);
            } catch (error) {
                return { refused: refusalOf(error) };
            }
            return { status: "met", result: `The rules on ${subject.phone} are the ones you asked for.`, use: ["The phone is told now, or as it next connects."] };
        },
        mayAnswer: (_need, by) => (by.maintainer === true ? undefined : "Only whoever manages the phone, signed in, can answer this."),
        nextTurn: () => false,
        // The same rules asked for again are the same card, a declined one included; other rules are a change of their own.
        key: (subject) => (subject.kind === "phone-rules" ? `${subject.phone} ${JSON.stringify(subject.rules)}` : ""),
    };
};
