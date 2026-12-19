import { parseGuardrailItemKey, type GuardrailRule, type Guardrails, type GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import type { AdmissionRule } from "@intentic/sandbox-contract/schemas/command-admission";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { computed, type ComputedRef, shallowRef } from "vue";
import { useSandboxSettings } from "../useSandboxSettings";
import { useNightQuestions } from "./nightQuestions";
import { type GuardrailWrite, useGuardrails } from "./useGuardrails";

// THE EXCEPTIONS TO THE POSTURE (2026-12-19): one list of every place this sandbox answers otherwise than Comfort or Secure
// says, whoever set it, so the posture reads as a promise with its exceptions named rather than a default anything may
// quietly undo. From the owner's guardrails document: a whole use case set apart, one item of one set apart. From the
// workspace's settings, which the agent can write and which may therefore only hold back more than the guardrails
// (docs/architecture/guardrails.md, "legacy"): an action held or refused, work of the owner's own setup held or refused,
// and the night hours' "save for morning" where the guardrails would go with the pick. Between them, a conversation that
// answers `agents.questions` its own way (its menu's "Proceed without asking"), the one scoped answer a conversation
// keeps on its card. The other yeses given to one conversation at a time (auto-approve, installs, a released secret) are
// Access ▸ Allowed's list, which the page links to beside this one.

export type GuardrailException =
    | { readonly kind: `useCase`; readonly useCase: GuardrailUseCase; readonly rule: GuardrailRule }
    | { readonly kind: `item`; readonly useCase: GuardrailUseCase; readonly item: string; readonly rule: GuardrailRule }
    | ({ readonly kind: `conversation` } & ConversationAnswer)
    | { readonly kind: `action`; readonly key: string; readonly rule: AdmissionRule }
    | { readonly kind: `admission`; readonly key: keyof SandboxSettings[`admission`]; readonly rule: AdmissionRule }
    | { readonly kind: `nightQuestions` };

/** One conversation's own answer to whether it goes ahead without asking, as its card carries it. */
export interface ConversationAnswer {
    readonly id: string;
    readonly title: string;
    readonly proceed: boolean;
}

export interface ExceptionSources {
    readonly document: Guardrails | undefined;
    readonly settings: Pick<SandboxSettings, `actionRules` | `admission` | `nightHours`> | undefined;
    /** The guardrails answer a question at night (a daemon that knows `agents.nightQuestions`), and what they answer. */
    readonly nightRule: GuardrailRule | undefined;
    /** This sandbox's live conversations that answer whether they proceed without asking on their own. */
    readonly conversations?: readonly ConversationAnswer[];
}

// The owner's own: a whole use case set apart, one item of one set apart.
const ownExceptions = (document: Guardrails | undefined): GuardrailException[] => {
    // SAFETY: the document parsed against GuardrailsSchema, whose `useCases` keys are GuardrailUseCase ids alone.
    const useCases = Object.entries(document?.useCases ?? {}) as [GuardrailUseCase, GuardrailRule | undefined][];
    const items = Object.entries(document?.items ?? {}).flatMap(([key, rule]) => {
        const parsed = parseGuardrailItemKey(key);
        return parsed === undefined ? [] : [{ kind: `item` as const, useCase: parsed.useCase, item: parsed.item, rule }];
    });
    return [...useCases.flatMap(([useCase, rule]) => (rule === undefined ? [] : [{ kind: `useCase` as const, useCase, rule }])), ...items];
};

// What the workspace's settings hold back further: an action, work of the owner's own setup, a night question.
const heldExceptions = (settings: ExceptionSources[`settings`], nightRule: GuardrailRule | undefined): GuardrailException[] => {
    const actions = Object.entries(settings?.actionRules ?? {}).flatMap(([key, rule]) => (rule === `allow` ? [] : [{ kind: `action` as const, key, rule }]));
    // SAFETY: the settings parsed against AdmissionPolicySchema, a closed object of those keys, each an AdmissionRule.
    const admission = (Object.entries(settings?.admission ?? {}) as [keyof SandboxSettings[`admission`], AdmissionRule][]).flatMap(([key, rule]) =>
        rule === `allow` ? [] : [{ kind: `admission` as const, key, rule }],
    );
    const night: GuardrailException[] = nightRule === `allow` && settings?.nightHours.questions === `defer` ? [{ kind: `nightQuestions` }] : [];
    return [...actions, ...admission, ...night];
};

/** Every exception, the guardrails' own first, then each conversation's own, then the settings' holds. */
export const guardrailExceptions = ({ document, settings, nightRule, conversations = [] }: ExceptionSources): readonly GuardrailException[] => [
    ...ownExceptions(document),
    ...conversations.map((conversation) => ({ kind: `conversation` as const, ...conversation })),
    ...heldExceptions(settings, nightRule),
];

/** One exception's name in a list, the same across reads. */
export const exceptionKey = (exception: GuardrailException): string => {
    switch (exception.kind) {
        case `useCase`:
            return `useCase:${exception.useCase}`;
        case `item`:
            return `item:${exception.useCase}:${exception.item}`;
        case `conversation`:
            return `conversation:${exception.id}`;
        case `action`:
            return `action:${exception.key}`;
        case `admission`:
            return `admission:${exception.key}`;
        default:
            return `nightQuestions`;
    }
};

/** What taking one exception back writes, which returns that answer to following the posture. */
export type ExceptionRemoval =
    | { readonly to: `guardrails`; readonly write: GuardrailWrite }
    | { readonly to: `conversation`; readonly id: string }
    | { readonly to: `settings`; readonly patch: Partial<SandboxSettings> };

/** The guardrails' own clear their answer; a conversation's own is cleared, so it follows again; a settings hold allows again (an action's key dropped, an admission key set to
 *  allow, the night question going with the pick). A settings hold before the settings are read writes nothing. */
export const exceptionRemoval = (exception: GuardrailException, settings: ExceptionSources[`settings`]): ExceptionRemoval | undefined => {
    switch (exception.kind) {
        case `useCase`:
            return { to: `guardrails`, write: { kind: `useCase`, useCase: exception.useCase, rule: undefined } };
        case `item`:
            return { to: `guardrails`, write: { kind: `item`, useCase: exception.useCase, item: exception.item, rule: undefined } };
        case `conversation`:
            return { to: `conversation`, id: exception.id };
        case `action`: {
            if (settings === undefined) {
                return undefined;
            }
            const { [exception.key]: _taken, ...rest } = settings.actionRules;
            return { to: `settings`, patch: { actionRules: rest } };
        }
        case `admission`:
            return settings === undefined ? undefined : { to: `settings`, patch: { admission: { ...settings.admission, [exception.key]: `allow` } } };
        default:
            return settings === undefined ? undefined : { to: `settings`, patch: { nightHours: { ...settings.nightHours, questions: `decide` } } };
    }
};

// Where this sandbox's conversations' own answers come from: the fleet, which the shell hands over
// (shell/WorkspaceRuntime.vue), so this model, and the Overview and Guardrails rows that read it, need not load the
// whole fleet store. Until then, and in a suite without the shell, there are none.
const conversationAnswers = shallowRef<() => readonly ConversationAnswer[]>(() => []);

/** Hands the exceptions their read of this sandbox's conversations' own answers. */
export const readConversationAnswersFrom = (read: () => readonly ConversationAnswer[]): void => {
    conversationAnswers.value = read;
};

/** The active sandbox's exceptions, read off its guardrails and its settings; empty until both are read. */
export function useGuardrailExceptions(): ComputedRef<readonly GuardrailException[]> {
    const guardrails = useGuardrails();
    const { settings } = useSandboxSettings();
    const nightQuestions = useNightQuestions(() => settings.value?.nightHours.questions);
    return computed(() =>
        guardrailExceptions({
            document: guardrails.document.value,
            settings: settings.value,
            nightRule: nightQuestions.guarded.value ? guardrails.decide(`agents.nightQuestions`)?.rule : undefined,
            conversations: conversationAnswers.value(),
        }),
    );
}
