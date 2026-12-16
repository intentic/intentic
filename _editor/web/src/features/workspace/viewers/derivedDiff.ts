import type { DerivedDiff, DiffSourceQuery } from "@intentic/sandbox-contract/schemas/diff";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { operationKey } from "../../../workbench/operations/operations";

// Both sides of a document's diff as the text fileq renders, the same rendering an agent reads instead of the bytes.
// `at` names another sandbox's daemon (a remote agent's review); absent, the active one.
export const readDerivedDiff = (source: DiffSourceQuery, at?: string): Promise<DerivedDiff> => sandboxRpc.diff.derived(source, { context: { at } });

/** The ledger's key for one diff's render: the query's content and the daemon it is asked of, so a rebuilt query is the same diff. */
export const DERIVED_DIFF = operationKey<DerivedDiff>()(
    (source: DiffSourceQuery, at?: string) => `workspace/derived-diff/${JSON.stringify([source, at ?? null])}`,
);
