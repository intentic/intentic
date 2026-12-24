import { managedRule } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { t } from "@intentic/ui/i18n";

// Pure functions over a rule list, no browser imports, so the agent menu and chat notice read rules without
// useRules.ts's queries.

// The three rules the Agent tab gives a row of their own are the ones a hands-off sandbox runs (the contract's
// `managedRule`), so the switch here and the mode never disagree on what landing, saving a version or backing up means. Only
// the label is this screen's: the reader's language, since a held-work line repeats it.
export const autoLandRule = (): Rule => ({ ...managedRule(`land`), label: t(`sandbox.words.landFinishedWorkAutomatically`) });
export const autoVersionRule = (): Rule => ({ ...managedRule(`version`), label: t(`sandbox.words.saveVersionAcceptedWork`) });
// What each saved version committed, pushed to the remote branch it tracks (the daemon's conversations/land/settle/push-landed.ts).
// Only ever after the version above: it pushes a commit a land made, so the Agent tab offers it beside that row alone.
export const autoPushRule = (): Rule => ({ ...managedRule(`push`), label: t(`sandbox.agentFinishedWork.backUpSaved`) });

// Resolves what the rules say before anything about the occasion is known: the first unconditional rule matching a
// moment, since a conditional rule can't match the unknown.

// Whether finished work lands with no agent-specific rule in play; no match defaults to held.
export const landsByDefault = (rules: readonly Rule[]): boolean => {
    const deciding = rules.find((rule) => rule.enabled && rule.moment === `agent.finished` && rule.when === undefined);
    return deciding?.action.kind === `verdict` && deciding.action.verdict === `allow`;
};
