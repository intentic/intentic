import { procedure } from "../protocol/route-meta.js";
import {
    GuardrailItemParamSchema,
    GuardrailItemSetSchema,
    GuardrailItemsSetSchema,
    GuardrailPaymentCapSetSchema,
    GuardrailPaymentConversationCapSetSchema,
    GuardrailPostureSetSchema,
    GuardrailsViewSchema,
    GuardrailUseCaseParamSchema,
    GuardrailUseCaseSetSchema,
} from "../schemas/guardrails.js";

// The guardrail posture (schemas/guardrails.ts): one switch between Comfort and Secure,
// an answer per use case, and one per item. Kept off the agent-writable workspace under the daemon's auth root. Every
// write loosens or tightens what the sandbox stops for, so each is the owner's or Full access's alone: no Secrets right,
// no panel process, no agent token and no extension token reaches one. The agent reads it, so its CLI can say what will
// wait for a person. The one an agent may ask for is `setItems`, and only a person's own yes on its card, from the owner or
// Full access, writes it: no guardrail and no standing yes answers that card (the daemon's manage/manage-gate.ts).
const readRoute = procedure.meta({ floor: "maintainer", control: "never", agent: true });
const writeRoute = procedure.meta({ floor: "maintainer", control: "never", panel: false, extension: false });

// Every write answers the whole view again, so the editor shows what each use case answers after the change.
export const guardrailsContract = {
    get: readRoute
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/guardrails",
            summary: "What the sandbox stops for, and why",
            description:
                "The posture (Comfort: nothing waits for a person; Secure: each use case asks), the owner's answers per use case and per item, the payment cap, and what every use case answers now with where that answer came from. Steps only a person can do, the hard rule and organisation pins are outside it and always hold.",
        })
        .output(GuardrailsViewSchema),
    setPosture: writeRoute
        .route({
            method: "PUT",
            path: "/guardrails/posture",
            summary: "Switch between Comfort and Secure",
            description:
                "Sets the sandbox-wide posture. The answers set per use case and per item stay and keep winning over it. Never the agent's to change.",
        })
        .input(GuardrailPostureSetSchema)
        .output(GuardrailsViewSchema),
    setPaymentCap: writeRoute
        .route({
            method: "PUT",
            path: "/guardrails/payment-cap",
            summary: "Set the largest payment that goes through unasked",
            description: "While payments are allowed, one at or under this amount in USD goes through unasked and one above it is queued for the owner.",
        })
        .input(GuardrailPaymentCapSetSchema)
        .output(GuardrailsViewSchema),
    setPaymentConversationCap: writeRoute
        .route({
            method: "PUT",
            path: "/guardrails/payment-conversation-cap",
            summary: "Set the most one conversation may spend in a day",
            description:
                "A UTC day's ceiling on what one conversation spends from the wallet, paid or still in flight, asked or not, under the wallet's own daily cap. Leaving the amount out removes the ceiling.",
        })
        .input(GuardrailPaymentConversationCapSetSchema)
        .output(GuardrailsViewSchema),
    setUseCase: writeRoute
        .route({
            method: "PUT",
            path: "/guardrails/use-cases/{useCase}",
            summary: "Set one use case's answer",
            description:
                "Answers a whole use case in place of the posture: allow, queue, ask or never, of the ones that use case takes. An answer it does not take is refused.",
        })
        .input(GuardrailUseCaseSetSchema)
        .output(GuardrailsViewSchema),
    clearUseCase: writeRoute
        .route({
            method: "DELETE",
            path: "/guardrails/use-cases/{useCase}",
            summary: "Let one use case follow the posture again",
            description: "Removes the owner's answer for a use case, so the posture decides it. Its per-item answers stay.",
        })
        .input(GuardrailUseCaseParamSchema)
        .output(GuardrailsViewSchema),
    // The item travels in the body: a secret's name or an action's key can hold a `/` or a `*`.
    setItem: writeRoute
        .route({
            method: "PUT",
            path: "/guardrails/items",
            summary: "Set one item's answer",
            description:
                "Answers one item of a use case (one secret, device, connection, provider, or outward action) in place of the use case's own answer. Refused for a use case set only as a whole, and for an answer it does not take.",
        })
        .input(GuardrailItemSetSchema)
        .output(GuardrailsViewSchema),
    // (2026-12-28) Several items at once, so an owner who asks for their computers to be trusted answers one card.
    setItems: writeRoute
        .meta({ agent: "card" })
        .route({
            method: "PUT",
            path: "/guardrails/items/several",
            summary: "Set several items' answers",
            description:
                "Answers several items of the use cases set per item at once, each in place of its use case's own answer. All of them or none: one refused, and nothing changes.",
        })
        .input(GuardrailItemsSetSchema)
        .output(GuardrailsViewSchema),
    clearItem: writeRoute
        .route({
            method: "DELETE",
            path: "/guardrails/items",
            summary: "Let one item follow its use case again",
            description: "Removes the owner's answer for one item, so its use case's answer, or the posture's, decides it.",
        })
        .input(GuardrailItemParamSchema)
        .output(GuardrailsViewSchema),
};
