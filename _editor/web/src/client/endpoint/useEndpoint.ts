import { computed, ref, shallowRef } from "vue";
import {
    couldBeOnThisMachine,
    type Endpoint,
    PLAIN_HTTP_REPROBE_FLOOR_MS,
    plainHttpStandsMs,
    probeEndpoint,
    shortcutFailedAlone,
    sandboxIdOf,
    selectEndpoint,
    settledEndpoint,
} from "./endpoint";
import { shortcutAnswer, useLocalShortcut } from "./localShortcut";
import { STREAM_MUX_ROUTE } from "@intentic/sandbox-contract/protocol/stream-mux";
import { measuredProtocol, setStreamCapacity, setStreamCarrier, setStreamOverflow, setStreamScope, streamCapacity, streamPermits } from "../../lib/streamBudget";
import { carriesStreams, driveStreamMux, muxSettled } from "../transport/muxCarrier";
import { supportsRoute } from "../sandbox/useDaemonRoutes";
import { useSandbox } from "../sandbox/useSandbox";
import { rememberedLocalId } from "../directory/deviceDirectory";
import { rememberRoute } from "./onThisComputer";

// Transport half of `useSandbox`: calls resolve through `daemonBase` here, while `daemonUrl` remains the sandbox's
// identity used elsewhere. Resolution stays off the critical path: the tunnel serves first paint, and a background
// probe swaps callers' base once a local address qualifies.

// Resolved endpoint per sandbox id, kept in memory only; a reload re-probes cheaply (LNA grant persists). A map, not an
// object: the id can come off the address (`?sandbox=`), and one named like an inherited property (`constructor`) must
// read as nothing resolved. Replaced whole on every change, which is what the shallow ref tracks.
// allow(module-state): the resolved endpoint per sandbox id, one entry per sandbox
const endpoints = shallowRef<ReadonlyMap<string, Endpoint>>(new Map());
// A demotion expires on a backoff that doubles per consecutive failure and caps at `DEMOTION_MAX_MS`; expiry
// permits the next reconnect's probe, it does not trigger one itself.
const DEMOTION_BASE_MS = 60_000;
const DEMOTION_MAX_MS = 30 * 60_000;

interface Demotion {
    readonly at: number;
    // Consecutive demotions the backoff is based on; cleared only by `reset`, never by an expiry.
    readonly streak: number;
}

const demoted = new Map<string, Demotion>();

const demotionHolds = (sandboxId: string, now: number): boolean => {
    const entry = demoted.get(sandboxId);
    if (entry === undefined) {
        return false;
    }
    const cooldown = Math.min(DEMOTION_BASE_MS * 2 ** (entry.streak - 1), DEMOTION_MAX_MS);
    return now - entry.at < cooldown;
};
// One in-flight resolve per sandbox: concurrent callers await it instead of starting their own.
const resolving = new Map<string, Promise<void>>();

const { active, activeSandboxId, daemonUrl } = useSandbox();
const { ask } = useLocalShortcut();

// Base every daemon call is appended to: the resolved endpoint if present, else the public URL. Falling back
// rather than blocking is what keeps resolution off the critical path.
const daemonBase = computed<string | undefined>(() => {
    const id = activeSandboxId.value;
    const resolved = id === undefined ? undefined : endpoints.value.get(id);
    return resolved?.base ?? daemonUrl.value;
});

// Whether the active sandbox is reached over the loopback shortcut; read by the connection driver (to gate
// demotion) and the shell's connection detail.
const usingLocal = computed(() => {
    const id = activeSandboxId.value;
    const kind = id === undefined ? undefined : endpoints.value.get(id)?.kind;
    // Either loopback variant counts: what matters for demotion is that a known-good address remains.
    return kind === `local` || kind === `local-insecure`;
});

// True when only the plain, non-multiplexing address is reachable: the browser's six-connections-per-origin
// ceiling then silently starves agents, so this is surfaced to the user rather than left as a diagnostic.
const degradedTransport = computed(() => {
    const id = activeSandboxId.value;
    return id !== undefined && endpoints.value.get(id)?.kind === `local-insecure`;
});

// The sandbox whose plain-HTTP pool actually made a stream wait (the overflow below). The plain address alone costs
// nothing until a third agent streams at once, and a brand-new sandbox answers on it for its first minute or so while
// its tunnel and certificate come up: telling the reader then names a limit that has not touched them.
// allow(module-state): one flag for the one window's active route
const starvedOn = ref<string | undefined>(undefined);
const transportStarved = computed(() => degradedTransport.value && starvedOn.value === activeSandboxId.value);

// Stream capacity depends on the protocol the browser negotiated with the address in use (streamBudget.ts), read live
// since the endpoint can change mid-stream. All three stream hooks live here because this module alone knows the
// transport.
const activeKind = (): Endpoint[`kind`] => {
    const id = activeSandboxId.value;
    return (id === undefined ? undefined : endpoints.value.get(id)?.kind) ?? `public`;
};
// The address in use when the browser does not multiplex to it (plain-HTTP loopback; the certified name under WebKit),
// and the daemon has not said it lacks the socket: the window carries its streams and calls on one WebSocket there
// (client/transport/muxCarrier.ts), and while that is open nothing is rationed. Until it opens, or once it fails, the
// streams take permits as before.
const unmultiplexedBase = (): string | undefined => {
    const base = daemonBase.value;
    return base !== undefined && streamCapacity(activeKind(), measuredProtocol(base)) !== Number.POSITIVE_INFINITY && supportsRoute(STREAM_MUX_ROUTE)
        ? base
        : undefined;
};
// Started by the app's boot (main.ts), never on import: the watch reads the active sandbox at once, and a module that
// is only imported (a suite whose useSandbox stands in for part of it, an import cycle) has none to read yet.
// allow(module-state): the one window's one driver
let drivingMux = false;
export const startStreamMux = (): void => {
    if (!drivingMux) {
        drivingMux = true;
        driveStreamMux(unmultiplexedBase);
    }
};
setStreamCapacity((stream) =>
    carriesStreams(daemonBase.value) ? Number.POSITIVE_INFINITY : streamPermits(activeKind(), measuredProtocol(daemonBase.value), stream),
);
setStreamCarrier((signal) => muxSettled(daemonBase.value, signal));
setStreamScope(() => daemonBase.value ?? `unaddressed`);
// A pool fills on the certified loopback name only where the browser is not known to multiplex there (WebKitGTK speaks
// HTTP/1.1 to it): new streams move to the tunnel, which does. Plain HTTP loopback is chosen only when the tunnel failed
// its probe, so it has nowhere to send them: it asks for a better address at once (plainHttpStarve), and the stream
// waits its turn.
setStreamOverflow(() => {
    const id = activeSandboxId.value;
    if (id === undefined) {
        return false;
    }
    const kind = activeKind();
    if (kind === `local`) {
        demote(id);
        return true;
    }
    if (kind === `local-insecure`) {
        starvedOn.value = id;
        plainHttpStarve(id);
    }
    return false;
});

// When each sandbox's endpoint resolved; `settledEndpoint` (endpoint.ts) ages a provisional one out with it.
const resolvedAt = new Map<string, number>();

/* THE PLAIN-HTTP LADDER (endpoint.ts plainHttpStandsMs), per sandbox: how many probes in a row chose plain HTTP, and
   whether a stream starved on its pool since the last probe, which cuts the wait to the floor. A starve used to delete
   the answer's timestamp instead, which `settledEndpoint` reads as "just now": the route then read as settled on every
   later resolve and was never asked about again, leaving the window on HTTP/1.1 for the page's life (2026-12-15). One
   timer for the window, since only the active sandbox is resolved; every ask goes through `resolve`, whose one probe in
   flight per sandbox the rest wait on. */
const plainHttpFound = new Map<string, number>();
const plainHttpStarved = new Set<string>();
let plainHttpReprobe: ReturnType<typeof setTimeout> | undefined;

// How long `id`'s plain-HTTP answer stands before the route is asked again.
const plainHttpStands = (id: string): number =>
    plainHttpStarved.has(id) ? PLAIN_HTTP_REPROBE_FLOOR_MS : plainHttpStandsMs(plainHttpFound.get(id) ?? 1);

// Arms the window's one re-ask for when the active sandbox's plain-HTTP answer has stood its time; nothing on any other
// route, or for a sandbox no longer active.
const armPlainHttpReprobe = (id: string): void => {
    clearTimeout(plainHttpReprobe);
    plainHttpReprobe = undefined;
    if (id !== activeSandboxId.value || endpoints.value.get(id)?.kind !== `local-insecure`) {
        return;
    }
    const left = (resolvedAt.get(id) ?? Date.now()) + plainHttpStands(id) - Date.now();
    // allow(product-polling): nothing announces a better route coming back (the tunnel healing, a stalled sandbox
    // answering again); armed only while plain HTTP is in use, backing off to a minute, gone the moment the route changes,
    // and brought forward by a starved stream, the one event that says the wait costs something.
    // allow(silent-catch): a probe that could not run leaves the route as it was, and the next frame or starve asks again.
    plainHttpReprobe = setTimeout(() => void resolve().catch(() => undefined), Math.max(0, left));
};

// A stream waited on plain HTTP's full pool: the route is asked again now, or once the last probe is the floor old.
const plainHttpStarve = (id: string): void => {
    plainHttpStarved.add(id);
    // allow(silent-catch): a probe that could not run leaves the route as it was, and the stream's next wait asks again.
    void resolve().catch(() => undefined);
};

// A probe for `id` chose `chosen` where `before` stood: the ladder climbs while it keeps choosing the same plain address
// and starts over on any other answer; a starve that asked early has had its answer.
const climbPlainHttp = (id: string, before: Endpoint | undefined, chosen: Endpoint): void => {
    plainHttpStarved.delete(id);
    const again = chosen.kind === `local-insecure` && before?.kind === `local-insecure` && before.base === chosen.base;
    if (chosen.kind === `local-insecure`) {
        plainHttpFound.set(id, again ? (plainHttpFound.get(id) ?? 1) + 1 : 1);
    } else {
        plainHttpFound.delete(id);
    }
    armPlainHttpReprobe(id);
};

// Qualifies the active sandbox's fastest address; safe to call on every reconnect or frame since it short-circuits
// once settled and coalesces concurrent callers.
const resolve = async (): Promise<void> => {
    const id = activeSandboxId.value;
    const url = daemonUrl.value;
    const sandbox = active.value;
    const now = Date.now();
    if (id === undefined || sandbox === undefined || url === undefined || url === `` || demotionHolds(id, now)) {
        return;
    }
    if (settledEndpoint(endpoints.value.get(id), resolvedAt.get(id), now, plainHttpStands(id))) {
        // Plain HTTP still standing: its re-ask is armed for when it stops (after a sandbox switch, or a starve inside the
        // floor, nothing else would arm it).
        armPlainHttpReprobe(id);
        return;
    }
    // Avoids asking about a shortcut that cannot exist for this browser; also checked inside `candidatesFor`.
    if (!couldBeOnThisMachine(sandbox)) {
        return;
    }
    // Returns without probing until loopback permission is allowed (loopback/localShortcut.ts, loopback/loopbackPermission.ts).
    const answer = await shortcutAnswer(id);
    if (answer !== `allowed`) {
        if (answer === `unasked`) {
            ask(id);
        }
        return;
    }
    const pending = resolving.get(id);
    if (pending !== undefined) {
        return pending;
    }
    const attempt = (async (): Promise<void> => {
        const endpoint = await selectEndpoint({
            daemonUrl: url,
            // Null on a member's row: no id to derive a loopback candidate from, so the tunnel it is (endpoint.ts).
            token: sandbox.token ?? undefined,
            // Null too on a row opened directly while the platform is down (directMode.ts): the id this device remembered
            // for it stands in, so a sandbox on this computer is still dialled here.
            localId: sandbox.token === null ? rememberedLocalId(id) : undefined,
            hosted: sandbox.hosted,
            // Forwarded, never recomputed: the platform owns the certificate zone (endpoint.ts Addressing).
            localHostname: sandbox.localHostname,
        });
        // Written under the id probed for, not whatever is active now, in case the sandbox switched mid-probe.
        if (!demotionHolds(id, Date.now())) {
            const before = endpoints.value.get(id);
            // Stamped even when the answer is unchanged, so a still-missing certificate still buys another interval.
            resolvedAt.set(id, Date.now());
            endpoints.value = new Map(endpoints.value).set(id, endpoint);
            climbPlainHttp(id, before, endpoint);
            // Kept past this visit, so the switcher's other rows can still say which sandboxes run here.
            rememberRoute(id, endpoint);
            // A better route is a fresh start: plain HTTP again later has to make a stream wait again to be said.
            if (endpoint.kind !== `local-insecure` && starvedOn.value === id) {
                starvedOn.value = undefined;
            }
        }
    })().finally(() => resolving.delete(id));
    resolving.set(id, attempt);
    return attempt;
};

// Falls back to the tunnel after a local-endpoint failure (docker restart, sleep, network change). Treated as a
// temporary repair: the backoff above re-admits the shortcut once it heals.
const demote = (sandboxId: string): void => {
    demoted.set(sandboxId, { at: Date.now(), streak: (demoted.get(sandboxId)?.streak ?? 0) + 1 });
    const rest = new Map(endpoints.value);
    rest.delete(sandboxId);
    resolvedAt.delete(sandboxId);
    endpoints.value = rest;
};

// Who hears that a loopback address stopped answering while the tunnel still does: the authenticated fetch drops the
// calls still waiting on it (sandboxAuthFetch.ts), which would otherwise each sit out the full headers deadline.
const routeLost = new Set<(base: string) => void>();

const onRouteLost = (listener: (base: string) => void): (() => void) => {
    routeLost.add(listener);
    return () => {
        routeLost.delete(listener);
    };
};

// Demotes only when the tunnel answers and the shortcut does not: a broken stream or a missed deadline is as often a
// busy daemon, which is no faster over the tunnel, and demoting then pins the window to the slow path for the whole
// backoff. Returns whether it demoted, since the caller's retry differs either way.
const demoteIfUnreachable = async (sandboxId: string): Promise<boolean> => {
    const endpoint = endpoints.value.get(sandboxId);
    const token = active.value?.token ?? undefined;
    const tunnel = daemonUrl.value;
    if (endpoint === undefined || token === undefined || token === `` || tunnel === undefined || tunnel === ``) {
        // No endpoint, token or tunnel to check against: demotes unconditionally rather than guessing.
        demote(sandboxId);
        return true;
    }
    if (!(await shortcutFailedAlone(endpoint, tunnel, await sandboxIdOf(token)))) {
        return false;
    }
    demote(sandboxId);
    for (const listener of routeLost) {
        listener(endpoint.base);
    }
    return true;
};

// The loopback address's re-check after the page slept, per sandbox. A machine waking from sleep can leave it dead for
// minutes (a port forward re-binding) while the tunnel answers at once; calls aimed at it wait for this verdict
// (sandboxAuthFetch.ts) instead of each sitting out the headers deadline before the fallback.
const rechecking = new Map<string, Promise<void>>();

// Asks the loopback address alone first, on its short budget, so a live one (the usual wake) holds nothing up; only a
// silent one goes on to ask the tunnel too, which decides whether to leave it.
const recheckAfterWake = (): void => {
    const id = activeSandboxId.value;
    const endpoint = id === undefined ? undefined : endpoints.value.get(id);
    const token = active.value?.token ?? undefined;
    if (id === undefined || endpoint === undefined || endpoint.kind === `public` || rechecking.has(id)) {
        return;
    }
    const check = (async (): Promise<void> => {
        if (token !== undefined && token !== `` && (await probeEndpoint(endpoint, await sandboxIdOf(token)))) {
            return;
        }
        await demoteIfUnreachable(id);
    })()
        // allow(silent-catch): a re-check that could not run leaves the address as it was, which a missed deadline still demotes.
        .catch(() => undefined)
        .finally(() => rechecking.delete(id));
    rechecking.set(id, check);
};

// The re-check a call to this sandbox should wait for, if one is running.
const routeRechecked = (sandboxId: string): Promise<void> | undefined => rechecking.get(sandboxId);

// Clears only the demotion, not any already-resolved endpoint, so switching sandboxes costs no probe or reconnect
// unless one was pending.
const reset = (sandboxId: string): void => {
    demoted.delete(sandboxId);
};

/**
 * WHERE A SANDBOX OTHER THAN THE OPEN ONE RUNS, found out once and remembered (onThisComputer.ts), for a part that needs to
 * know before the reader has gone into it: Intentic OS's dock, which offers a sandbox on this computer its apps and one
 * elsewhere only a way to it (shell/os/osDock.ts). The same probe the open sandbox gets, and only where the loopback
 * shortcut is already allowed: nothing is asked of the reader for it. A probe nobody answered leaves what was known.
 */
export const probeWhereItRuns = async (sandbox: {
    readonly id: string;
    readonly daemonUrl: string | null;
    readonly token: string | null;
    readonly hosted: object | null;
    readonly localHostname: string | null;
}): Promise<void> => {
    if (sandbox.daemonUrl === null || !couldBeOnThisMachine(sandbox) || (await shortcutAnswer(sandbox.id)) !== `allowed`) {
        return;
    }
    const endpoint = await selectEndpoint({
        daemonUrl: sandbox.daemonUrl,
        token: sandbox.token ?? undefined,
        localId: sandbox.token === null ? rememberedLocalId(sandbox.id) : undefined,
        hosted: sandbox.hosted,
        localHostname: sandbox.localHostname,
    });
    rememberRoute(sandbox.id, endpoint);
};

export function useEndpoint() {
    return {
        daemonBase,
        usingLocal,
        degradedTransport,
        transportStarved,
        resolve,
        demote,
        demoteIfUnreachable,
        reset,
        recheckAfterWake,
        routeRechecked,
        onRouteLost,
    };
}
