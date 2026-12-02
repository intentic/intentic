import { resolveGuardrail } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { unstubbed } from "@intentic/testing";
import { createGuardrailsService, type GuardrailsService } from "./guardrails-service.js";
import { GUARDRAILS_UNREADABLE, type GuardrailsStore } from "./guardrails-store.js";

// The owner's guardrails held in memory, checked against the schema on write as the file store checks them: the one fake
// of the store seam, for the service's and the routes' suites and every gate's that asks `guardrails.rule`.
export const memoryGuardrails = (initial: Partial<Guardrails> = {}): GuardrailsStore & { readonly unreadable: (on: boolean) => void } => {
    let value = GuardrailsSchema.parse(initial);
    let unreadable = false;
    const listeners = new Set<() => void>();
    return {
        get: async () => ({ guardrails: unreadable ? GUARDRAILS_UNREADABLE : value, unreadable }),
        update: async (change) => {
            value = GuardrailsSchema.parse(change(unreadable ? GUARDRAILS_UNREADABLE : value));
            unreadable = false;
            for (const listener of listeners) {
                listener();
            }
            return value;
        },
        onSet: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        // Stands in for a file that is there but cannot be read, until the next write replaces it.
        unreadable: (on) => {
            unreadable = on;
        },
    };
};

/** The service over a document in memory, already read: `rule` answers from `initial` at once. */
export const guardrailsFake = async (initial: Partial<Guardrails> = {}): Promise<GuardrailsService> => {
    const service = createGuardrailsService({ store: memoryGuardrails(initial) });
    await service.read();
    return service;
};

/** The owner's guardrails as a gate or a turn's plan reads them, answered at once from `document` (Comfort with no overrides by default). */
export const guardrailsAt = (document: Partial<Guardrails> = {}): GuardrailsService => {
    const parsed = GuardrailsSchema.parse(document);
    return unstubbed<GuardrailsService>("guardrails", {
        rule: (useCase, query) => resolveGuardrail(parsed, useCase, query),
        resolve: async (useCase, query) => resolveGuardrail(parsed, useCase, query),
        read: async () => ({ guardrails: parsed, unreadable: false }),
    });
};
