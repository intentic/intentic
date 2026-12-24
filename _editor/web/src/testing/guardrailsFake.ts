import { documentRule, effectiveGuardrails, postureDefault } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { guardrailItemKey, type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { computed, type Ref, ref } from "vue";
import type { GuardrailsModel, GuardrailWrite } from "../models/sandbox/guardrails/useGuardrails";

// A guardrails document a suite holds in hand, answered by the contract's own resolver, for a component test that
// mocks `models/sandbox/guardrails/useGuardrails` or hands `model()` through its seam (`GUARDRAILS_MODEL`): every write
// lands in the document as the daemon's route would, and is kept on `writes` to assert. `canSet` is the reader's right to
// change them (the owner or Full access); `served` false is a sandbox from before guardrails, which answers none.

export interface GuardrailsFake {
    readonly document: Ref<Guardrails>;
    readonly canSet: Ref<boolean>;
    readonly served: Ref<boolean>;
    readonly writes: GuardrailWrite[];
    readonly model: () => GuardrailsModel;
}

const applied = (document: Guardrails, change: GuardrailWrite): Guardrails => {
    switch (change.kind) {
        case `posture`:
            return { ...document, posture: change.posture };
        case `cap`:
            return { ...document, paymentCapUsd: change.paymentCapUsd };
        case `conversationCap`: {
            const { paymentConversationCapUsd: _cleared, ...rest } = document;
            return change.paymentConversationCapUsd === undefined ? rest : { ...rest, paymentConversationCapUsd: change.paymentConversationCapUsd };
        }
        case `useCase`: {
            const useCases = { ...document.useCases };
            if (change.rule === undefined) {
                delete useCases[change.useCase];
            } else {
                useCases[change.useCase] = change.rule;
            }
            return { ...document, useCases };
        }
        case `item`: {
            const items = { ...document.items };
            const key = guardrailItemKey(change.useCase, change.item);
            if (change.rule === undefined) {
                delete items[key];
            } else {
                items[key] = change.rule;
            }
            return { ...document, items };
        }
    }
};

export const guardrailsFake = (initial: Partial<Guardrails> = {}): GuardrailsFake => {
    const document = ref<Guardrails>(GuardrailsSchema.parse(initial));
    const canSet = ref(true);
    const served = ref(true);
    const writes: GuardrailWrite[] = [];
    const model = (): GuardrailsModel => ({
        served: computed(() => served.value),
        conversationCapServed: computed(() => served.value),
        view: computed(() =>
            served.value ? { guardrails: document.value, unreadable: false, effective: [...effectiveGuardrails(document.value)] } : undefined,
        ),
        document: computed(() => (served.value ? document.value : undefined)),
        canSet: computed(() => served.value && canSet.value),
        decide: (useCase, item) => (served.value ? documentRule(document.value, useCase, item) : undefined),
        follows: (useCase, item) => (served.value ? documentRule({ ...document.value, items: {} }, useCase, item).rule : undefined),
        knows: () => true,
        postureRule: (useCase) => (served.value ? postureDefault(document.value.posture, useCase) : undefined),
        write: async (change) => {
            writes.push(change);
            document.value = applied(document.value, change);
        },
        saving: computed(() => false),
        refusal: computed(() => undefined),
        // SAFETY: a read that answered, which is every state a component under this fake is drawn in.
        loaded:computed(() => ({ state: `ready`, data: undefined, refreshing: false, refreshError: undefined })) as GuardrailsModel[`loaded`],
    });
    return { document, canSet, served, writes, model };
};
