import { join } from "node:path";
import type { CompositionCore } from "../composition.js";
import { defineSlice } from "../seams/slice.js";
import { createGuardrailsService, type GuardrailsService } from "./guardrails-service.js";
import { fileGuardrails, guardrailsDocument } from "./guardrails-store.js";

export interface GuardrailsSlice {
    // What every gate does where it would stop for a person: `guardrails.rule(useCase, query)` (guardrails-service.ts),
    // from the owner's document under the auth root.
    readonly guardrails: GuardrailsService;
}

export const guardrailsSlice = defineSlice<GuardrailsSlice>({
    // Read through the organisation's pins, where an organisation holds the sandbox (compliance/org-pins.ts). A file
    // changed behind the service's back is written back as the service holds it, and said here.
    build: ({ authRoot, guardrailsPins, logger }: Pick<CompositionCore, "authRoot" | "guardrailsPins" | "logger">) => ({
        guardrails: createGuardrailsService({
            store: fileGuardrails(join(authRoot, guardrailsDocument.path)),
            pins: guardrailsPins,
            onDrift: (found) =>
                logger.warn(
                    { found: found.unreadable ? "unreadable" : found.guardrails },
                    "guardrails: guardrails.json was changed outside the owner's routes; holding the owner's last answer and writing it back",
                ),
        }),
    }),
});
