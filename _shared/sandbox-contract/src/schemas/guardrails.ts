import { z } from "zod";

// THE GUARDRAIL POSTURE: what the sandbox does where something would stop for a person.
// One sandbox-wide posture, Comfort (nothing waits for a person) or Secure (each use case's card, as before), and under it
// an answer per use case and per item (one secret, one device, one connector, one provider). Stored by the daemon under
// its auth root (guardrails/guardrails-store.ts), off the agent-writable workspace, and written only by the owner's route.
// What each use case answers under each posture, and how an answer is resolved, is policy/guardrails/resolve.ts.

// Loosest to strictest. allow: it runs. queue: it does not run now and the turn does not wait; the owner's later yes
// wakes the conversation to make the call again. ask: today's card, the turn waits. never: refused.
export const GUARDRAIL_RULES = ["allow", "queue", "ask", "never"] as const;
export const GuardrailRuleSchema = z
    .enum(GUARDRAIL_RULES)
    .describe(
        "allow: it runs. queue: it does not run now and the turn carries on and may end; it waits for the owner as a need with no clock, and their yes wakes the conversation to make the same call again, which then runs once. ask: a card, and the turn waits for the answer. never: refused.",
    );
export type GuardrailRule = z.infer<typeof GuardrailRuleSchema>;

export const GuardrailPostureSchema = z
    .enum(["comfort", "secure"])
    .describe("comfort: nothing waits for a person, except the few things only a person can do. secure: every use case asks, as each card did before.");
export type GuardrailPosture = z.infer<typeof GuardrailPostureSchema>;

// Every place the posture decides, by id. Stored in the owner's document, so an id is never renamed or reused.
export const GUARDRAIL_USE_CASES = [
    "sandbox.commands",
    "sandbox.installs",
    "devices.commands",
    "devices.admin",
    "secrets.newHost",
    "connectors.requests",
    "agents.spawnAfterOutside",
    "outward.actions",
    "outside.strangers",
    "outside.risky",
    "agents.questions",
    "sandbox.restart",
    "agents.nightQuestions",
    "capabilities.proposals",
    "capabilities.extensions",
    "capabilities.deviceDefaults",
    "payments",
    "work.starts",
    "contacts.accept",
    "sandbox.manage",
] as const;
export const GuardrailUseCaseSchema = z.enum(GUARDRAIL_USE_CASES).describe("Which kind of decision, by id.");
export type GuardrailUseCase = z.infer<typeof GuardrailUseCaseSchema>;

// What each use case may be set to. A gate with no way to hold a call for later offers no `queue`; one whose card is the
// only safe answer short of running offers no `never`.
export const GUARDRAIL_ALLOWED_RULES = {
    "sandbox.commands": ["allow", "ask"],
    "sandbox.installs": ["allow", "ask", "never"],
    "devices.commands": ["allow", "ask"],
    "devices.admin": ["allow", "ask"],
    "secrets.newHost": ["allow", "queue", "ask", "never"],
    "connectors.requests": ["allow", "ask"],
    "agents.spawnAfterOutside": ["allow", "ask", "never"],
    "outward.actions": ["allow", "queue", "ask", "never"],
    "outside.strangers": ["allow", "ask", "never"],
    "outside.risky": ["allow", "queue", "ask"],
    "agents.questions": ["allow", "ask"],
    "sandbox.restart": ["allow", "ask"],
    // A question an agent asks while the owner is away (schemas/when-away.ts; at night, until 2026-12-22, which its stored
    // name keeps): allow answers it with the agent's own recommendation, queue keeps it until they are back while the agent
    // finishes everything else. Nothing asks: a question nobody is there to answer is what this exists to spare.
    "agents.nightQuestions": ["allow", "queue"],
    "capabilities.proposals": ["allow", "ask"],
    "capabilities.extensions": ["allow", "ask"],
    "capabilities.deviceDefaults": ["allow", "ask"],
    payments: ["allow", "queue", "ask", "never"],
    // What the owner's own setup starts, per what starts it; what a stranger starts is `outside.strangers`.
    "work.starts": ["allow", "ask", "never"],
    // An automation's agent accepting another sandbox's contact request by itself, for messages only.
    "contacts.accept": ["allow", "ask"],
    // (2026-12-28) What a person does with this sandbox in the editor, done by an agent: a runner added, a conversation's
    // work landed, an extension updated (protocol/route-meta.ts `AgentPress`), and the settings it asks for.
    "sandbox.manage": ["allow", "ask", "never"],
} as const satisfies { readonly [U in GuardrailUseCase]: readonly GuardrailRule[] };

// An item that takes fewer answers than its use case: a CI runner would time out waiting for a person.
const GUARDRAIL_ITEM_RULES: Readonly<Record<string, readonly GuardrailRule[]>> = { "work.starts:workflow": ["allow", "never"] };

// What one item of a use case is, for the use cases set per item; undefined for one set only as a whole.
export const GUARDRAIL_ITEM_KINDS = {
    "sandbox.commands": undefined,
    "sandbox.installs": undefined,
    "devices.commands": "a device's capability id",
    "devices.admin": "a device's capability id",
    "secrets.newHost": "a secret's name",
    "connectors.requests": "a connection's capability id",
    "agents.spawnAfterOutside": "a provider",
    "outward.actions": "`<provider>.<type>`, or `<provider>.*` for every action of one provider",
    "outside.strangers": undefined,
    "outside.risky": undefined,
    "agents.questions": undefined,
    "sandbox.restart": undefined,
    "agents.nightQuestions": undefined,
    "capabilities.proposals": undefined,
    "capabilities.extensions": undefined,
    "capabilities.deviceDefaults": undefined,
    payments: undefined,
    "work.starts": "what starts it: `schedule`, `event`, `listener`, `workspace` or `workflow`",
    "contacts.accept": undefined,
    "sandbox.manage": undefined,
} as const satisfies { readonly [U in GuardrailUseCase]: string | undefined };

export const GUARDRAIL_ITEM_MAX = 200;
export const GUARDRAIL_ITEMS_MAX = 1000;

// A USD amount as a decimal string, never a float: the wallet does arithmetic in atomic units (schemas/capabilities.ts).
export const GuardrailUsdSchema = z.string().regex(/^\d+(\.\d{1,6})?$/, "a USD amount like 10 or 0.50 (up to six decimals)");

// An item override's key: `<useCase>:<item>`. Use case ids hold no colon, so the first one splits it.
export const guardrailItemKey = (useCase: GuardrailUseCase, item: string): string => `${useCase}:${item}`;

/** The rules a use case, or one item of it, may be set to, loosest first. */
export const guardrailRulesOf = (useCase: GuardrailUseCase, item?: string): readonly GuardrailRule[] =>
    (item === undefined ? undefined : GUARDRAIL_ITEM_RULES[guardrailItemKey(useCase, item)]) ?? GUARDRAIL_ALLOWED_RULES[useCase];

/** Whether a use case, or one item of it, may be set to a rule. */
export const guardrailAllows = (useCase: GuardrailUseCase, rule: GuardrailRule, item?: string): boolean => guardrailRulesOf(useCase, item).includes(rule);

/** An item key back to its use case and item; undefined for a key naming no use case set per item, or no item. */
export const parseGuardrailItemKey = (key: string): { readonly useCase: GuardrailUseCase; readonly item: string } | undefined => {
    const colon = key.indexOf(":");
    const parsed = GuardrailUseCaseSchema.safeParse(key.slice(0, colon));
    const item = key.slice(colon + 1);
    if (colon === -1 || !parsed.success || GUARDRAIL_ITEM_KINDS[parsed.data] === undefined || item.length === 0 || item.length > GUARDRAIL_ITEM_MAX) {
        return undefined;
    }
    return { useCase: parsed.data, item };
};

/** Why one override cannot stand, said to the person who set it; undefined when it may. */
export const guardrailOverrideRefusal = (useCase: GuardrailUseCase, rule: GuardrailRule, item?: string): string | undefined =>
    guardrailAllows(useCase, rule, item)
        ? undefined
        : `${item === undefined ? useCase : guardrailItemKey(useCase, item)} cannot be set to ${rule}: it takes ${guardrailRulesOf(useCase, item).join(", ")}`;

const ItemOverridesSchema = z
    .record(z.string(), GuardrailRuleSchema)
    .describe("The owner's answer for one item of a use case, keyed `<useCase>:<item>` (`secrets.newHost:GITHUB_TOKEN`, `outward.actions:slack.*`). Wins over the use case's own answer.");

// The owner's document, as stored (guardrails.json under the daemon's auth root) and as the routes answer it. Absent,
// every field reads as its default: Comfort, with no overrides.
export const GuardrailsSchema = z
    .object({
        posture: GuardrailPostureSchema.default("comfort"),
        useCases: z
            .partialRecord(GuardrailUseCaseSchema, GuardrailRuleSchema)
            .default({})
            .describe("The owner's answer for a whole use case, in place of the posture's. A use case not listed follows the posture."),
        items: ItemOverridesSchema.default({}),
        paymentCapUsd: GuardrailUsdSchema.default("10").describe(
            "The largest payment that goes through unasked while payments are allowed; one above it is queued for the owner.",
        ),
        // (2026-12-21) A daily ceiling per conversation (an automation's runs share their conversation's), under the
        // wallet's own daily cap. Absent: none beyond the wallet's.
        paymentConversationCapUsd: GuardrailUsdSchema.optional().describe(
            "The most one conversation may spend from the wallet in a UTC day, asked or not. Absent: only the wallet's daily cap applies.",
        ),
    })
    .superRefine((document, ctx) => {
        for (const [useCase, rule] of Object.entries(document.useCases)) {
            const refusal = rule === undefined ? undefined : guardrailOverrideRefusal(GuardrailUseCaseSchema.parse(useCase), rule);
            if (refusal !== undefined) {
                ctx.addIssue({ code: "custom", path: ["useCases", useCase], message: refusal });
            }
        }
        const keys = Object.keys(document.items);
        if (keys.length > GUARDRAIL_ITEMS_MAX) {
            ctx.addIssue({ code: "custom", path: ["items"], message: `at most ${GUARDRAIL_ITEMS_MAX} item overrides` });
        }
        for (const key of keys) {
            const parsed = parseGuardrailItemKey(key);
            const rule = document.items[key];
            const refusal =
                parsed === undefined
                    ? `${key} is not <useCase>:<item> for a use case set per item`
                    : rule === undefined
                      ? undefined
                      : guardrailOverrideRefusal(parsed.useCase, rule, parsed.item);
            if (refusal !== undefined) {
                ctx.addIssue({ code: "custom", path: ["items", key], message: refusal });
            }
        }
    });
export type Guardrails = z.infer<typeof GuardrailsSchema>;

// Where a resolved answer came from, so a card or a log line can say why. item, useCase, posture: the owner's document,
// most specific first. cap: a payment above the owner's cap, queued. legacy: a stricter rule from settings.json, which was
// weighed too until 2026-12-24; only a call queued before then says it. outside: the turn took in outside content and this is one of the risky calls (policy/guardrails/resolve.ts).
export const GuardrailSourceSchema = z
    .enum(["item", "useCase", "posture", "cap", "legacy", "outside"])
    .describe(
        "Where the answer came from: item, useCase or posture (the owner's guardrails, most specific first); cap (a payment above the owner's cap); legacy (a stricter rule the workspace's settings held, before the guardrails took those over); outside (the turn took in outside content).",
    );
export type GuardrailSource = z.infer<typeof GuardrailSourceSchema>;

export const GuardrailDecisionSchema = z.object({
    rule: GuardrailRuleSchema,
    source: GuardrailSourceSchema,
});
export type GuardrailDecision = z.infer<typeof GuardrailDecisionSchema>;

export const GuardrailEffectiveSchema = GuardrailDecisionSchema.extend({
    useCase: GuardrailUseCaseSchema,
}).describe("What a use case answers now as a whole, before any item or outside content is weighed.");
export type GuardrailEffective = z.infer<typeof GuardrailEffectiveSchema>;

// The routes' answer: the owner's document, whether it could be read, and what each use case answers now.
export const GuardrailsViewSchema = z.object({
    guardrails: GuardrailsSchema,
    unreadable: z
        .boolean()
        .describe("The stored document could not be read: every use case answers as Secure with no overrides until the owner saves a change, which replaces it."),
    effective: z.array(GuardrailEffectiveSchema).describe("Every use case, in the order the editor lists them, with its answer and where it came from."),
});
export type GuardrailsView = z.infer<typeof GuardrailsViewSchema>;

export const GuardrailPostureSetSchema = z.object({ posture: GuardrailPostureSchema });

export const GuardrailPaymentCapSetSchema = z.object({ paymentCapUsd: GuardrailUsdSchema.describe("The largest payment that goes through unasked.") });

export const GuardrailPaymentConversationCapSetSchema = z.object({
    paymentConversationCapUsd: GuardrailUsdSchema.optional().describe(
        "The most one conversation may spend from the wallet in a UTC day. Absent: no ceiling beyond the wallet's daily cap.",
    ),
});

export const GuardrailUseCaseParamSchema = z.object({ useCase: GuardrailUseCaseSchema });

export const GuardrailUseCaseSetSchema = GuardrailUseCaseParamSchema.extend({
    rule: GuardrailRuleSchema.describe("The answer for the whole use case, in place of the posture's. One the use case does not take is refused."),
});

export const GuardrailItemParamSchema = GuardrailUseCaseParamSchema.extend({
    item: z
        .string()
        .min(1)
        .max(GUARDRAIL_ITEM_MAX)
        .describe("Which item of the use case: a secret's name, a device's or connection's capability id, a provider, or `<provider>.<type>` / `<provider>.*`."),
});

export const GuardrailItemSetSchema = GuardrailItemParamSchema.extend({
    rule: GuardrailRuleSchema.describe("The answer for this one item, in place of the use case's. One the use case does not take is refused."),
});

export const GuardrailItemsSetSchema = z.object({
    items: z.array(GuardrailItemSetSchema).min(1).max(50).describe("Each item with its answer: `{useCase, item, rule}`."),
});
