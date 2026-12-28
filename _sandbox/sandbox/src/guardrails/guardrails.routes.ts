import { guardrailsContract } from "@intentic/sandbox-contract/contracts/guardrails.contract";
import { effectiveGuardrails } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import {
    GUARDRAIL_ITEM_KINDS,
    type Guardrails,
    type GuardrailsView,
    type GuardrailUseCase,
    guardrailItemKey,
    guardrailOverrideRefusal,
    type GuardrailRule,
} from "@intentic/sandbox-contract/schemas/guardrails";
import { AUDIT_TARGET_MAX } from "@intentic/sandbox-contract/schemas/audit";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import type { Services } from "../composition.js";
import type { GuardrailsState } from "./guardrails-store.js";

// The owner's guardrails: the read every editor page and the agent's CLI answer from, and the writes. Who may write is
// the contract's to say (guardrails.contract.ts): the owner or Full access, never a panel process, and an agent only by
// their own yes on its card (`setItems`, manage/manage-gate.ts), so a handler here only refuses what no caller may write (an answer its use case does not take, an item of a use case set
// only as a whole, a change that would undo what the sandbox's organisation pinned) and records what changed for the
// audit trail (audit/audit-http.ts AUDITED_CHANGES).

export type GuardrailsRoutesDeps = Pick<Services, "guardrails">;

const viewOf = (state: GuardrailsState): GuardrailsView => ({
    guardrails: state.guardrails,
    unreadable: state.unreadable,
    effective: [...effectiveGuardrails(state.guardrails)],
});

const refuseOverride = (useCase: GuardrailUseCase, rule: GuardrailRule, item?: string): void => {
    const refusal = guardrailOverrideRefusal(useCase, rule, item);
    if (refusal !== undefined) {
        throw new ORPCError("BAD_REQUEST", { message: refusal });
    }
};

const refuseUnitemised = (useCase: GuardrailUseCase): void => {
    if (GUARDRAIL_ITEM_KINDS[useCase] === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: `${useCase} is set only as a whole, not per item` });
    }
};

// A copy of a record without one key.
const without = <R extends object>(record: R, key: string): R => {
    const copy = { ...record };
    Reflect.deleteProperty(copy, key);
    return copy;
};

export const createGuardrailsRoutes = (services: GuardrailsRoutesDeps) => {
    const i = implement(guardrailsContract).$context<OrpcContext>();
    const write = async (change: (current: Guardrails) => Guardrails, target: string, details: Record<string, string>): Promise<GuardrailsView> => {
        // Refused with the items named, rather than stored and read back pinned, which would leave the page showing a value
        // that did not stick (compliance/org-pins.ts).
        const pinned = await services.guardrails.refusal(change);
        if (pinned !== undefined) {
            throw new ORPCError("FORBIDDEN", { message: pinned });
        }
        noteAudit({ target, details });
        return viewOf(await services.guardrails.update(change));
    };
    return {
        get: i.get.handler(async () => viewOf(await services.guardrails.read())),
        setPosture: i.setPosture.handler(async ({ input }) =>
            write((current) => ({ ...current, posture: input.posture }), "posture", { posture: input.posture }),
        ),
        setPaymentCap: i.setPaymentCap.handler(async ({ input }) =>
            write((current) => ({ ...current, paymentCapUsd: input.paymentCapUsd }), "paymentCapUsd", { paymentCapUsd: input.paymentCapUsd }),
        ),
        // (2026-12-21) The most one conversation may spend in a day; left out, no ceiling beyond the wallet's own.
        setPaymentConversationCap: i.setPaymentConversationCap.handler(async ({ input }) => {
            const cap = input.paymentConversationCapUsd;
            return write(
                (current) => (cap === undefined ? without(current, "paymentConversationCapUsd") : { ...current, paymentConversationCapUsd: cap }),
                "paymentConversationCapUsd",
                { paymentConversationCapUsd: cap ?? "cleared" },
            );
        }),
        setUseCase: i.setUseCase.handler(async ({ input }) => {
            refuseOverride(input.useCase, input.rule);
            return write((current) => ({ ...current, useCases: { ...current.useCases, [input.useCase]: input.rule } }), input.useCase, {
                rule: input.rule,
            });
        }),
        clearUseCase: i.clearUseCase.handler(async ({ input }) =>
            write((current) => ({ ...current, useCases: without(current.useCases, input.useCase) }), input.useCase, { rule: "cleared" }),
        ),
        setItem: i.setItem.handler(async ({ input }) => {
            refuseUnitemised(input.useCase);
            refuseOverride(input.useCase, input.rule, input.item);
            const key = guardrailItemKey(input.useCase, input.item);
            return write((current) => ({ ...current, items: { ...current.items, [key]: input.rule } }), key, { rule: input.rule });
        }),
        setItems: i.setItems.handler(async ({ input }) => {
            for (const { useCase, rule, item } of input.items) {
                refuseUnitemised(useCase);
                refuseOverride(useCase, rule, item);
            }
            const set = Object.fromEntries(input.items.map(({ useCase, item, rule }) => [guardrailItemKey(useCase, item), rule]));
            return write((current) => ({ ...current, items: { ...current.items, ...set } }), Object.keys(set).join(", ").slice(0, AUDIT_TARGET_MAX), set);
        }),
        clearItem: i.clearItem.handler(async ({ input }) => {
            const key = guardrailItemKey(input.useCase, input.item);
            return write((current) => ({ ...current, items: without(current.items, key) }), key, { rule: "cleared" });
        }),
    };
};
