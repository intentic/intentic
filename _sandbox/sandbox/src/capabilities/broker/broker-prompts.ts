import { type AskDeps, askPerson, verdictOf } from "../../guard/ask-person.js";
import { cardRun } from "../../guard/card-offers.js";
import type { Grants } from "../../grants/grants.js";
import type { GatewayAnswer, RuleAsk, RulePrompts } from "./broker-gateway.js";

// The person behind a card's `ask` rules: a permission card in the conversation the request's address was minted for,
// and the "allow requests like this in this conversation" it can leave behind. A pass is a person's yes, so it is kept
// as every other one is (grants/grants.ts `rule`): it survives a restart, it is listed on Needs you →
// What you have allowed, and taking it back there asks again from the next request. 2026-10-12: passes lived in a Set
// for the daemon's life, so a restart dropped a yes the owner could not see or take back; rejected for that.

export interface RulePromptDeps {
    readonly asks: AskDeps;
    // Asked from memory: the gateway's verdict is synchronous (broker-gateway.ts `passed`).
    readonly grants: Pick<Grants, "held">;
}

const titleOf = (input: RuleAsk): string => `Let the agent send ${input.method} ${input.target} with ${input.name}?`;

const explainOf = (input: RuleAsk): string =>
    `${input.name}'s rules ask a person before ${input.method} requests like this one${input.why === undefined ? "" : `: ${input.why}`}. ` +
    "The credential gateway holds the request until you answer; the agent never sees the credential either way.";

// The words the Allowed list shows for a pass: what the person said yes to, and with which credential.
const saidOf = (input: RuleAsk): string => `${input.method} ${input.target} with ${input.name}`;

export const createRulePrompts = (deps: RulePromptDeps): RulePrompts => ({
    canPark: (conversationId) => cardRun(deps.asks, conversationId) !== undefined,
    passed: (conversationId, capability, rule) => conversationId !== undefined && deps.grants.held({ kind: "rule", conversationId, capability, what: rule }) !== undefined,
    ask: async (input): Promise<GatewayAnswer> =>
        verdictOf(
            await askPerson(deps.asks, {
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
            }),
        ),
});
