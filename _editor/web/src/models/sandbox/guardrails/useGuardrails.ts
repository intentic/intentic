import { documentRule, postureDefault } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type {
    GuardrailDecision,
    GuardrailPosture,
    GuardrailRule,
    Guardrails,
    GuardrailsView,
    GuardrailUseCase,
} from "@intentic/sandbox-contract/schemas/guardrails";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { useMutation } from "@tanstack/vue-query";
import { computed, type ComputedRef, hasInjectionContext, inject, type InjectionKey } from "vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { rpcKey } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { releasePosture } from "./heldPosture";

// THE GUARDRAIL POSTURE as the editor reads and writes it: the owner's document under
// the daemon's auth root, through its own routes, never settings.json. Every write answers the whole view again, which
// replaces the cached read, so each control shows what the sandbox answers the moment the write lands. What a use case
// or an item answers is the contract's own resolver over that document, so this page and the daemon's gates cannot
// disagree. A daemon older than these routes serves none of them: `served` is false and every answer is undefined.

/** One write: which route, with what. A `rule` of undefined lets the use case or item follow again. */
export type GuardrailWrite =
    | { readonly kind: `posture`; readonly posture: GuardrailPosture }
    | { readonly kind: `cap`; readonly paymentCapUsd: string }
    | { readonly kind: `conversationCap`; readonly paymentConversationCapUsd: string | undefined }
    | { readonly kind: `useCase`; readonly useCase: GuardrailUseCase; readonly rule: GuardrailRule | undefined }
    | { readonly kind: `item`; readonly useCase: GuardrailUseCase; readonly item: string; readonly rule: GuardrailRule | undefined };

export interface GuardrailsModel {
    /** The daemon serves the guardrails routes. */
    readonly served: ComputedRef<boolean>;
    /** It also takes a day's ceiling per conversation on payments (2026-12-21); an older one serves the rest. */
    readonly conversationCapServed: ComputedRef<boolean>;
    readonly view: ComputedRef<GuardrailsView | undefined>;
    readonly document: ComputedRef<Guardrails | undefined>;
    /** The reader may change them: the owner or Full access, as the routes' own floor says. */
    readonly canSet: ComputedRef<boolean>;
    /** What a use case answers, or one item of it; undefined until the document is read. */
    readonly decide: (useCase: GuardrailUseCase, item?: string) => GuardrailDecision | undefined;
    /** What an item answers while nothing is set for it. */
    readonly follows: (useCase: GuardrailUseCase, item: string) => GuardrailRule | undefined;
    /** The sandbox keeps this use case, so an answer can be set for it. */
    readonly knows: (useCase: GuardrailUseCase) => boolean;
    /** What the posture alone gives a use case; undefined until the document is read. */
    readonly postureRule: (useCase: GuardrailUseCase) => GuardrailRule | undefined;
    readonly write: (change: GuardrailWrite) => Promise<void>;
    readonly saving: ComputedRef<boolean>;
    /** This caller's last write as the daemon refused it; gone once the next one starts. */
    readonly refusal: ComputedRef<NoticeModel | undefined>;
    readonly loaded: ReturnType<typeof useSandboxQuery>[`loaded`];
}

/** The seam a suite hands a model through (testing/guardrailsFake.ts); absent, the sandbox's own guardrails are read. */
export const GUARDRAILS_MODEL: InjectionKey<GuardrailsModel> = Symbol(`guardrailsModel`);

export function useGuardrails(): GuardrailsModel {
    const handed = hasInjectionContext() ? inject(GUARDRAILS_MODEL, undefined) : undefined;
    if (handed !== undefined) {
        return handed;
    }
    const served = computed(() => supportsRoute(`guardrails.get`));
    const { query, loaded } = useSandboxQuery({ ...rpcQuery(`guardrails.get`), enabled: served });
    const access = useAccess();

    const view = computed<GuardrailsView | undefined>(() => (served.value ? query.data.value : undefined));
    const document = computed(() => view.value?.guardrails);

    const call = (change: GuardrailWrite): Promise<GuardrailsView> => {
        const rpc = sandboxRpc.guardrails;
        switch (change.kind) {
            case `posture`:
                return rpc.setPosture({ posture: change.posture });
            case `cap`:
                return rpc.setPaymentCap({ paymentCapUsd: change.paymentCapUsd });
            case `conversationCap`:
                // Left out, the ceiling is removed.
                return rpc.setPaymentConversationCap(
                    change.paymentConversationCapUsd === undefined ? {} : { paymentConversationCapUsd: change.paymentConversationCapUsd },
                );
            case `useCase`:
                return change.rule === undefined ? rpc.clearUseCase({ useCase: change.useCase }) : rpc.setUseCase({ useCase: change.useCase, rule: change.rule });
            case `item`:
                return change.rule === undefined
                    ? rpc.clearItem({ useCase: change.useCase, item: change.item })
                    : rpc.setItem({ useCase: change.useCase, item: change.item, rule: change.rule });
        }
    };
    const save = useMutation(
        {
            mutationFn: call,
            onSuccess: (next, change) => {
                queryClient.setQueryData(rpcKey(`guardrails.get`), next);
                // The owner's own posture answers over the one the sandbox was made with, not yet written (heldPosture.ts).
                const id = activeSandboxId.value;
                if (change.kind === `posture` && id !== undefined) {
                    releasePosture(id);
                }
            },
        },
        // Same client the read uses, named rather than injected (see useSandboxQuery).
        queryClient,
    );

    return {
        served,
        conversationCapServed: computed(() => served.value && supportsRoute(`guardrails.setPaymentConversationCap`)),
        view,
        document,
        canSet: computed(() => served.value && access.can(`guardrails.setItem`)),
        decide: (useCase, item) => (document.value === undefined ? undefined : documentRule(document.value, useCase, item)),
        follows: (useCase, item) => (document.value === undefined ? undefined : documentRule({ ...document.value, items: {} }, useCase, item).rule),
        // compat(daemon<1.486.0): such a daemon has no `sandbox.manage`.
        // compat(daemon<1.470.0): such a daemon keeps neither `work.starts` nor `contacts.accept`, and refuses an answer for one.
        knows: (useCase) => view.value === undefined || view.value.effective.some((known) => known.useCase === useCase),
        postureRule: (useCase) => (document.value === undefined ? undefined : postureDefault(document.value.posture, useCase)),
        write: async (change) => {
            // the mutation keeps its own error, which `refusal` below shows beside the control that
            // made the write; rethrowing would only reach a picker's change handler, which has nothing to do with it.
            await save.mutateAsync(change).catch(() => undefined);
        },
        saving: computed(() => save.isPending.value),
        refusal: computed(() => (save.error.value === null ? undefined : noticeFrom(save.error.value, t(`sandbox.guardrails.couldNotSave`)))),
        loaded,
    };
}
