import { parseGuardrailItemKey, type GuardrailRule, type Guardrails, type GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { computed, type ComputedRef, shallowRef } from "vue";
import { type GuardrailWrite, useGuardrails } from "./useGuardrails";

// THE EXCEPTIONS TO THE POSTURE (2026-12-19): one list of every place this sandbox answers otherwise than Comfort or Secure
// says, so the posture reads as a promise with its exceptions named rather than a default anything may quietly undo. From
// the owner's guardrails document: a whole use case set apart, one item of one set apart. Beside them, a conversation that
// answers `agents.questions` its own way (its menu's "Proceed without asking"), the one scoped answer a conversation
// keeps on its card. The other yeses given to one conversation at a time (auto-approve, installs, a released secret) are
// Access ▸ Allowed's list, which the page links to beside this one.

export type GuardrailException =
    | { readonly kind: `useCase`; readonly useCase: GuardrailUseCase; readonly rule: GuardrailRule }
    | { readonly kind: `item`; readonly useCase: GuardrailUseCase; readonly item: string; readonly rule: GuardrailRule }
    | ({ readonly kind: `conversation` } & ConversationAnswer);

/** One conversation's own answer to whether it goes ahead without asking, as its card carries it. */
export interface ConversationAnswer {
    readonly id: string;
    readonly title: string;
    readonly proceed: boolean;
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

/** Every exception: the guardrails' own first, then each of this sandbox's live conversations that answers for itself. */
export const guardrailExceptions = (document: Guardrails | undefined, conversations: readonly ConversationAnswer[]): readonly GuardrailException[] => [
    ...ownExceptions(document),
    ...conversations.map((conversation) => ({ kind: `conversation` as const, ...conversation })),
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
    }
};

/** What clearing one of the guardrails' own writes, which returns that answer to following the posture. */
export const clearing = (exception: Exclude<GuardrailException, { kind: `conversation` }>): GuardrailWrite =>
    exception.kind === `useCase`
        ? { kind: `useCase`, useCase: exception.useCase, rule: undefined }
        : { kind: `item`, useCase: exception.useCase, item: exception.item, rule: undefined };

// Where this sandbox's conversations' own answers come from: the fleet, which the shell hands over
// (shell/WorkspaceRuntime.vue), so this model, and the Overview and Guardrails rows that read it, need not load the
// whole fleet store. Until then, and in a suite without the shell, there are none.
const conversationAnswers = shallowRef<() => readonly ConversationAnswer[]>(() => []);

/** Hands the exceptions their read of this sandbox's conversations' own answers. */
export const readConversationAnswersFrom = (read: () => readonly ConversationAnswer[]): void => {
    conversationAnswers.value = read;
};

/** The active sandbox's exceptions, read off its guardrails; none of its own until they are read. */
export function useGuardrailExceptions(): ComputedRef<readonly GuardrailException[]> {
    const { document } = useGuardrails();
    return computed(() => guardrailExceptions(document.value, conversationAnswers.value()));
}
