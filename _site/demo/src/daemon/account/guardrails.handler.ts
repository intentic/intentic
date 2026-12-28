import { refuse } from "@intentic/contract-serve";
import { effectiveGuardrails } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import {
    type Guardrails,
    guardrailItemKey,
    guardrailOverrideRefusal,
    type GuardrailRule,
    GuardrailsSchema,
    type GuardrailsView,
    type GuardrailUseCase,
    parseGuardrailItemKey,
} from "@intentic/sandbox-contract/schemas/guardrails";
import type { Doors } from "../doors";

// The owner's guardrails a few weeks into a sandbox left in Comfort: two use cases set apart from the posture (package
// installs and extensions ask), and an answer for one item each of a secret (the Stripe webhook secret, which has a host
// list on Secrets), a computer (the build server's card) and a service (Discord, whose messages wait for a yes). The
// payment cap is raised from the default. Every write answers the whole view, refuses what the daemon's route would, and
// sticks until a reload; what each use case answers is the contract's own resolver, so the page cannot disagree with it.

const SEED: Guardrails = GuardrailsSchema.parse({
    posture: `comfort`,
    useCases: { "sandbox.installs": `ask`, "capabilities.extensions": `ask` },
    items: {
        "secrets.newHost:STRIPE_WEBHOOK_SECRET": `ask`,
        "devices.commands:build-box": `ask`,
        "outward.actions:discord.*": `queue`,
    },
    paymentCapUsd: `25`,
});

let document = SEED;

const view = (): GuardrailsView => ({ guardrails: document, unreadable: false, effective: [...effectiveGuardrails(document)] });

const written = (next: Guardrails): GuardrailsView => {
    document = next;
    return view();
};

const allowed = (useCase: GuardrailUseCase, rule: GuardrailRule): void => {
    const refusal = guardrailOverrideRefusal(useCase, rule);
    if (refusal !== undefined) {
        refuse(refusal, 400);
    }
};

// The item key the document keeps an answer under, refused for a use case set only as a whole.
const keyOf = (useCase: GuardrailUseCase, item: string): string => {
    const key = guardrailItemKey(useCase, item);
    return parseGuardrailItemKey(key) === undefined ? refuse(`${useCase} is set only as a whole, not per item`, 400) : key;
};

export const guardrailsDoors = {
    get: view,
    setPosture: ({ posture }) => written({ ...document, posture }),
    setPaymentCap: ({ paymentCapUsd }) => written({ ...document, paymentCapUsd }),
    // Absent clears it, as the daemon's route does: no cap of a conversation's own.
    setPaymentConversationCap: ({ paymentConversationCapUsd }) => {
        const { paymentConversationCapUsd: _cleared, ...rest } = document;
        return written(paymentConversationCapUsd === undefined ? rest : { ...rest, paymentConversationCapUsd });
    },
    setUseCase: ({ useCase, rule }) => {
        allowed(useCase, rule);
        return written({ ...document, useCases: { ...document.useCases, [useCase]: rule } });
    },
    clearUseCase: ({ useCase }) => {
        const useCases = { ...document.useCases };
        delete useCases[useCase];
        return written({ ...document, useCases });
    },
    setItem: ({ useCase, item, rule }) => {
        const key = keyOf(useCase, item);
        allowed(useCase, rule);
        return written({ ...document, items: { ...document.items, [key]: rule } });
    },
    setItems: ({ items }) => {
        const set = Object.fromEntries(items.map(({ useCase, item, rule }) => [keyOf(useCase, item), rule]));
        items.forEach(({ useCase, rule }) => allowed(useCase, rule));
        return written({ ...document, items: { ...document.items, ...set } });
    },
    clearItem: ({ useCase, item }) => {
        const items = { ...document.items };
        delete items[keyOf(useCase, item)];
        return written({ ...document, items });
    },
} satisfies Doors<`guardrails`>;
