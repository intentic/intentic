import type { GuardrailPosture, GuardrailRule, GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { itemCoversOutside } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { IconName, PickerOption } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { HintLane } from "../../../components/hint/hintLanes";

// The guardrails in the reader's words: each answer, each posture, each use case, and the groups the page lists them in,
// by the question a reader brings (what happens in the sandbox, on my computers, with my secrets…) rather than by the
// daemon's ids, which never reach the screen.

/** A picker's choice that sets nothing, so the use case follows the posture, or the item its use case. */
export const FOLLOW = `follow`;
export type RuleChoice = GuardrailRule | typeof FOLLOW;

/** Each answer's glyph, wherever one is drawn. */
export const RULE_ICONS = { allow: `check-circle`, queue: `clock`, ask: `question-circle`, never: `times` } as const satisfies Record<GuardrailRule, IconName>;

export const ruleWord = (rule: GuardrailRule): string => t(`sandbox.guardrails.rule.${rule}`);
const ruleHint = (rule: GuardrailRule): string => t(`sandbox.guardrails.ruleHint.${rule}`);
/** What an answer means set for one item: one computer's Allow reaches further than following a rule that allows. */
export const itemRuleHint = (useCase: GuardrailUseCase, rule: GuardrailRule): string =>
    rule === `allow` && itemCoversOutside(useCase) ? t(`sandbox.guardrails.ruleHint.allowComputer`) : ruleHint(rule);
export const postureWord = (posture: GuardrailPosture): string => t(`sandbox.guardrails.posture.${posture}.title`);

/**
 * The answers a picker offers: following first, worded as what it gives now and what it follows ("Allow · Comfort"), so
 * the closed picker always says what happens; then each answer the use case takes, loosest first.
 */
export const ruleChoices = (
    rules: readonly GuardrailRule[],
    follow: { readonly rule: GuardrailRule; readonly from: string; readonly hint: string },
    hintOf: (rule: GuardrailRule) => string = ruleHint,
): readonly PickerOption<RuleChoice>[] => [
    { value: FOLLOW, label: t(`sandbox.guardrails.follow`, { rule: ruleWord(follow.rule), from: follow.from }), hint: follow.hint, icon: RULE_ICONS[follow.rule] },
    ...rules.map((rule) => ({ value: rule, label: ruleWord(rule), hint: hintOf(rule), icon: RULE_ICONS[rule] })),
];

// A use case's id holds a dot, which a catalog key cannot: `sandbox.commands` is `sandboxCommands` there.
const wordKey = (useCase: GuardrailUseCase): string => useCase.replace(/\.(\w)/g, (_match, letter: string) => letter.toUpperCase());
export const useCaseTitle = (useCase: GuardrailUseCase): string => t(`sandbox.guardrails.useCase.${wordKey(useCase)}.title`);

// What each use case's card draws: the things that count as it, or what comes of an answer where the answer's own word
// leaves that open.
const USE_CASE_CARDS = {
    "sandbox.commands": [`allow`, `ask`],
    "sandbox.installs": [`counts`],
    "sandbox.restart": [`allow`],
    "devices.commands": [`counts`],
    "devices.admin": [`counts`],
    "secrets.newHost": [`counts`],
    "connectors.requests": [`counts`],
    "agents.questions": [`allow`],
    "agents.nightQuestions": [`allow`, `queue`],
    "agents.spawnAfterOutside": [`counts`],
    "outward.actions": [`counts`],
    "outside.strangers": [`counts`],
    "outside.risky": [`counts`],
    "capabilities.proposals": [`counts`, `allow`],
    "capabilities.extensions": [`counts`],
    "capabilities.deviceDefaults": [`counts`],
    payments: [`allow`],
    "work.starts": [`counts`],
    "contacts.accept": [`counts`],
    "sandbox.manage": [`counts`, `ask`],
} as const satisfies Record<GuardrailUseCase, readonly (GuardrailRule | `counts`)[]>;

/** The card on a use case's name: its one line, and its lanes. The catalogs write a lane whole, its boxes apart by " · " or " → ". */
export const useCaseCard = (useCase: GuardrailUseCase): { readonly title: string; readonly lanes: readonly HintLane[] } => {
    const word = (part: string): string => t(`sandbox.guardrails.useCase.${wordKey(useCase)}.${part}`);
    return {
        title: word(`hint`),
        lanes: USE_CASE_CARDS[useCase].map((lane) =>
            lane === `counts`
                ? {
                      name: t(`sandbox.guardrails.countsAs`),
                      apart: true,
                      steps: word(lane)
                          .split(` · `)
                          .map((text) => ({ text })),
                  }
                : {
                      name: ruleWord(lane),
                      steps: word(lane)
                          .split(` → `)
                          .map((text) => ({ text })),
                  },
        ),
    };
};

// Each row's mark, telling the rows of a group apart at a glance; never the answer's own glyph, which the picker draws.
export const USE_CASE_ICONS = {
    "sandbox.commands": `shield`,
    "sandbox.installs": `box`,
    "sandbox.restart": `refresh`,
    "devices.commands": `terminal`,
    "devices.admin": `lock`,
    "secrets.newHost": `key`,
    "connectors.requests": `plug`,
    "agents.questions": `comments`,
    "agents.nightQuestions": `moon`,
    "agents.spawnAfterOutside": `subagents`,
    "outward.actions": `send`,
    "outside.strangers": `users`,
    "outside.risky": `exclamation-triangle`,
    "capabilities.proposals": `wrench`,
    "capabilities.extensions": `extensions`,
    "capabilities.deviceDefaults": `desktop`,
    payments: `credit-card`,
    "work.starts": `automations`,
    "contacts.accept": `envelope`,
    "sandbox.manage": `sliders-h`,
} as const satisfies Record<GuardrailUseCase, IconName>;

/** The page's groups, by the question a reader brings, each with the use cases that answer it. */
export const GUARDRAIL_GROUPS = [
    { key: `sandbox`, useCases: [`sandbox.commands`, `sandbox.installs`, `sandbox.manage`, `sandbox.restart`] },
    { key: `computers`, useCases: [`devices.commands`, `devices.admin`] },
    { key: `secrets`, useCases: [`secrets.newHost`, `connectors.requests`] },
    { key: `agents`, useCases: [`agents.questions`, `agents.nightQuestions`, `agents.spawnAfterOutside`, `contacts.accept`] },
    { key: `world`, useCases: [`outward.actions`, `outside.strangers`, `outside.risky`] },
    { key: `starts`, useCases: [`work.starts`] },
    { key: `capabilities`, useCases: [`capabilities.proposals`, `capabilities.extensions`, `capabilities.deviceDefaults`] },
    { key: `money`, useCases: [`payments`] },
] as const satisfies readonly { readonly key: string; readonly useCases: readonly GuardrailUseCase[] }[];
export type GuardrailGroupKey = (typeof GUARDRAIL_GROUPS)[number][`key`];
export const groupTitle = (key: GuardrailGroupKey): string => t(`sandbox.guardrails.group.${key}`);

/**
 * Whether the safety judge is off: while flagged commands run unasked (the guardrails' `sandbox.commands` allows them), no
 * judge reads them. Until the guardrails are read it is not said to be off: an answer not known yet is no switch.
 */
export const judgeOff = (served: boolean, commands: GuardrailRule | undefined): boolean => served && commands === `allow`;
