import { type AskDeps, askPerson, verdictOf } from "../../guard/ask-person.js";
import { cardRun } from "../../guard/card-offers.js";
import type { ConversationGrants } from "../../roles/conversation-grants.js";
import type { GatewayAnswer, RuleAsk, RulePrompts } from "./broker-gateway.js";

// The person behind a card's `ask` rules: a permission card in the conversation the request's address was minted for,
// and the "allow requests like this in this conversation" it can leave behind. A pass is a person's yes, so it is kept
// as every other one is (roles/conversation-grants.ts `rules`): it survives a restart, it is listed on Needs you →
// What you have allowed, and taking it back there asks again from the next request. 2026-10-12: passes lived in a Set
// for the daemon's life, so a restart dropped a yes the owner could not see or take back; rejected for that.

export interface RulePromptDeps {
    readonly asks: AskDeps;
    readonly grants: Pick<ConversationGrants, "all" | "of" | "onChange">;
    // Where a pass file that could not be read is said; the gateway then asks, as it would with no pass.
    readonly warn: (message: string, cause?: unknown) => void;
}

const passKey = (capability: string, rule: string): string => `${capability}\u0000${rule}`;

const titleOf = (input: RuleAsk): string => `Let the agent send ${input.method} ${input.target} with ${input.name}?`;

const explainOf = (input: RuleAsk): string =>
    `${input.name}'s rules ask a person before ${input.method} requests like this one${input.why === undefined ? "" : `: ${input.why}`}. ` +
    "The credential gateway holds the request until you answer; the agent never sees the credential either way.";

// The words the Allowed list shows for a pass: what the person said yes to, and with which credential.
const saidOf = (input: RuleAsk): string => `${input.method} ${input.target} with ${input.name}`;

export const createRulePrompts = (deps: RulePromptDeps): RulePrompts & { readonly forget: (conversationId: string) => void } => {
    // The gateway's verdict reads passes synchronously (broker-gateway.ts `passed`), so they are mirrored here from the
    // kept grants: read once at boot, and again for a conversation whenever its grants change, which is how a pass taken
    // back on the Allowed list stops answering for it.
    const passes = new Map<string, ReadonlySet<string>>();
    const mirror = (conversationId: string, rules: readonly { readonly capability: string; readonly rule: string }[] | undefined): void => {
        if (rules === undefined || rules.length === 0) {
            passes.delete(conversationId);
            return;
        }
        passes.set(conversationId, new Set(rules.map((pass) => passKey(pass.capability, pass.rule))));
    };
    const unreadable = (cause: unknown): void =>
        deps.warn("credential gateway: the kept passes could not be read, so their requests ask again", cause);
    void deps.grants.all().then((all) => {
        for (const [conversationId, grant] of Object.entries(all)) {
            mirror(conversationId, grant.rules);
        }
    }, unreadable);
    const reread = (conversationId: string): Promise<void> => deps.grants.of(conversationId).then((grant) => mirror(conversationId, grant?.rules), unreadable);
    deps.grants.onChange((conversationId) => void reread(conversationId));
    return {
        canPark: (conversationId) => cardRun(deps.asks, conversationId) !== undefined,
        passed: (conversationId, capability, rule) =>
            conversationId !== undefined && passes.get(conversationId)?.has(passKey(capability, rule)) === true,
        // The kept grants go with the conversation through conversation-grants.ts `forget`; this drops the mirror now,
        // rather than when that write is heard.
        forget: (conversationId) => {
            passes.delete(conversationId);
        },
        ask: async (input): Promise<GatewayAnswer> => {
            const answered = await askPerson(deps.asks, {
                gate: "gateway",
                conversationId: input.conversationId,
                key: [input.capability, input.rule, input.method, input.target].join("\u0000"),
                words: {
                    doing: `sending ${saidOf(input)}`,
                    notYet: "It has not been sent yet",
                    again: "Send exactly the same request again now.",
                    declinedSo: "it was not sent",
                },
                standing: "any",
                wait: { signal: input.signal },
                judge: () => ({
                    card: {
                        kind: "permission",
                        toolName: "credential-gateway",
                        title: titleOf(input),
                        displayName: "Use credential",
                        explain: explainOf(input),
                        alwaysLabel: `Allow requests like this with ${input.name} in this conversation`,
                    },
                    // Both "allow requests like this" and "allow everything" leave the pass (conversations/asks/ask-calls.ts).
                    keeps: { keeps: "gateway-rule", capability: input.capability, rule: input.rule, said: saidOf(input) },
                }),
            });
            // The pass a yes left is mirrored before the request goes, so one right behind it passes.
            if (answered.yes && input.conversationId !== undefined) {
                await reread(input.conversationId);
            }
            return verdictOf(answered);
        },
    };
};
