import type { ToolCallCheck } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";

// What the endpoint card says of each model's tool-call test (the daemon's endpoints/endpoint-tool-calls.ts), one row per
// model the server lists. The daemon's checks carry the reason and what is under way; the catalog row's own `toolCalls`
// stands in where an older read of the checks has not caught up with it.

// helper: kept to one-shot jobs already (its server cannot call tools, or it is the quick-jobs model), so not tested.
export type ToolCallState = "failed" | "verified" | "testing" | "queued" | "untested" | "helper";

export interface ToolCallRow {
    readonly id: string;
    readonly label: string;
    readonly state: ToolCallState;
    // failed: what the model did instead. untested: why the last try could not reach it.
    readonly reason: string | undefined;
    // A verdict stands, so the press tests it again rather than for the first time.
    readonly tested: boolean;
}

// Failures first, as the thing a reader opens this for; the rest in the server's own order.
const rank = (row: ToolCallRow): number => (row.state === `failed` ? 0 : 1);

const stateOf = (model: Model, check: ToolCallCheck | undefined): ToolCallState => {
    if (model.helperOnly !== undefined) {
        return `helper`;
    }
    if (check?.testing === `now`) {
        return `testing`;
    }
    if (check?.testing === `queued`) {
        return `queued`;
    }
    return check?.verdict ?? model.toolCalls ?? `untested`;
};

export const toolCallRows = (models: readonly Model[], checks: readonly ToolCallCheck[]): ToolCallRow[] => {
    const byModel = new Map(checks.map((check) => [check.model, check]));
    const rows = models.map((model): ToolCallRow => {
        const check = byModel.get(model.id);
        const state = stateOf(model, check);
        const reason = state === `failed` || state === `untested` ? check?.reason : undefined;
        return { id: model.id, label: model.label, state, reason, tested: (check?.verdict ?? model.toolCalls) !== undefined };
    });
    return rows.toSorted((left, right) => rank(left) - rank(right));
};

// Whether a read of the checks should come again soon: something is under way.
export const testsUnderWay = (checks: readonly ToolCallCheck[] | undefined): boolean => (checks ?? []).some((check) => check.testing !== undefined);
