import { computed, type Ref } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { type rpcKey, rpcKeyAt } from "../../../lib/queryKeys";
import { rpcQuery, type RpcQueryOptions } from "../rpcQuery";
import type { ProcedureInput, ProcedureName, SandboxRpc } from "../sandboxRpc";
import { supportsRouteAt } from "../useDaemonRoutes";
import { useSandbox } from "../useSandbox";
import { aimedRpc } from "./aimedRpc";
import { perSandbox } from "./perSandbox";

// A SANDBOX NAMED BY ID. The window has one active sandbox (app/storage/activeSandbox.ts), and the plain doors speak of
// it: `sandboxRpc` aims there, `rpcKey` keys there, `supportsRoute` answers for its daemon. Anything about another
// sandbox names its id in the call, and `sandboxScopeOf(id)` hands out those doors aimed at it. The active sandbox is
// never a second entry: for its own id they aim nowhere (`at()` is undefined) and key as `rpcKey` does, so one read is
// one cache entry and one call.

export interface SandboxScope {
    // The id to aim a call or a read at, undefined while that sandbox is the active one.
    readonly at: () => string | undefined;
    // Proven reachable by a live connection: only the active sandbox has one, so another sandbox reads false here and
    // finds out by asking (a failed read is its unreachability).
    readonly reachable: Readonly<Ref<boolean>>;
    // The app's client aimed at this sandbox: every call aimed with `at` and paced as background (nobody waits on it, so it
    // never raises a sign-in).
    readonly rpc: SandboxRpc;
    readonly supportsRoute: (name: string) => boolean;
    // The query key of a procedure's read in this sandbox, the same entry `rpcKey` names for the active one.
    readonly key: typeof rpcKey;
    // `rpcQuery` aimed here, read as a background and an ambient one, neither retried nor reported when that sandbox is
    // asleep (queryPersistence.ts AMBIENT_READ).
    readonly query: typeof rpcQuery;
}

const { reachable: activeReachable } = useSandbox();

// SAFETY: the bound version takes exactly rpcQuery's arguments and only fills in the `at` and `background` the caller
// left out, so it keeps rpcQuery's own signature.
const boundQuery = (at: () => string | undefined): typeof rpcQuery =>
    ((procedure: ProcedureName, input?: ProcedureInput<ProcedureName>, options: RpcQueryOptions = {}) =>
        rpcQuery(procedure, input as never, { at, background: true, ambient: true, ...options })) as typeof rpcQuery;

const scopeOver = (id: string): SandboxScope => {
    const at = (): string | undefined => (id === activeSandboxId.value ? undefined : id);
    return {
        at,
        reachable: computed(() => at() === undefined && activeReachable.value),
        rpc: aimedRpc(at, { background: true }),
        supportsRoute: (name) => supportsRouteAt(id, name),
        // An id's key equals `rpcKey`'s while it is the active one (queryKeys.ts), so naming it is one entry either way.
        key: (procedure, input, ...marks) => rpcKeyAt(id, procedure, input, ...marks),
        query: boundQuery(at),
    };
};

const named = perSandbox(scopeOver);

/** The scope of sandbox `id`, one per id for the window's life, so every reader of it shares its keys and its calls. */
export const sandboxScopeOf = (id: string): SandboxScope => named.of(id);
