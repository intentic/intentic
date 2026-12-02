import { GUARDRAILS_DEFAULT } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

// The owner's guardrails (schemas/guardrails.ts, docs/architecture/guardrails.md): the posture, the answers per use case
// and per item, and the payment cap. Kept under the auth root beside the secret host guards, mode 0600, since
// `.intentic/config/` is agent-editable and a turn must not loosen what it stops for. Written only by the owner's routes
// (guardrails.routes.ts) through this store.
export const guardrailsDocument = defineDocument({
    root: "auth",
    path: "guardrails.json",
    schema: GuardrailsSchema,
});

// A file that is there but cannot be read: Secure with no overrides, the stricter reading, until the owner saves a change,
// which sets the unreadable file aside (`guardrails.json.corrupt`) and starts again from this. A missing file is Comfort.
export const GUARDRAILS_UNREADABLE: Guardrails = { ...GUARDRAILS_DEFAULT, posture: "secure" };

export interface GuardrailsState {
    readonly guardrails: Guardrails;
    // The stored file could not be read, and `guardrails` is the stricter reading standing in for it.
    readonly unreadable: boolean;
}

export interface GuardrailsStore {
    readonly get: () => Promise<GuardrailsState>;
    // Read-change-write, serialized; the change's result is checked against the schema before it is written, so an
    // override its use case does not take throws (a ZodError) and nothing is written. Answers what was written.
    readonly update: (change: (current: Guardrails) => Guardrails) => Promise<Guardrails>;
    // Hears every write through this store, once it has landed.
    readonly onSet: (listener: () => void) => () => void;
}

export const fileGuardrails = (path: string): GuardrailsStore => {
    const file = openDocument(guardrailsDocument, path, {
        fallback: () => GUARDRAILS_DEFAULT,
        mode: 0o600,
    });
    const listeners = new Set<() => void>();
    return {
        get: async () => {
            const state = await file.state();
            return state.unreadable ? { guardrails: GUARDRAILS_UNREADABLE, unreadable: true } : { guardrails: state.value, unreadable: false };
        },
        update: async (change) => {
            // An unreadable file reads as its fallback inside `update`: the change starts from the stricter reading instead,
            // the one every gate was answering from.
            const before = await file.state();
            const written = await file.update((current) => GuardrailsSchema.parse(change(before.unreadable ? GUARDRAILS_UNREADABLE : current)));
            for (const listener of listeners) {
                listener();
            }
            return written;
        },
        onSet: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
