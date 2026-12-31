import type { StatusVariant } from "@intentic/ui";
import { isBlocked, type ConnectionState } from "../../../client/sandbox/connection";
import { t } from "@intentic/ui/i18n";

// `reachable` is the exact request-layer answer (may a daemon call be made now); this projection is the calmer UI
// answer (no workspace yet, warming, briefly stale, or a wait long enough to explain). Keeps every surface from
// inventing its own offline threshold.

// Added on top of the watchdog's own liveness allowance, so ordinary stalls don't read as an outage.
export const SANDBOX_QUIET_AFTER_MS = 30_000;

// How soon a sandbox seen alive reads as busy, on top of that same allowance: once there is a reason to give, the mark on
// the settings' gear gives it, so a page that stopped moving is not left unexplained for half a minute. Longer than a reconnect takes.
// (2026-12-27)
export const SANDBOX_BUSY_AFTER_MS = 5_000;

// How long a sandbox the edge says is not dialled in is still given the benefit of the doubt: a container that
// restarts is detached for a few seconds. Lives here rather than in the gate because the gate's words and this
// projection's dot must change their mind at the same moment, or the switcher and the card disagree on screen.
export const DETACHED_AFTER_MS = 20_000;

// `busy` and `unreachable` are the same wait told apart by evidence: busy is an outage the diagnosis saw a sign of life in
// (diagnosis/diagnose.ts `isAlive`), unreachable one it saw none in. Only the second is ever called offline.
export type SandboxAvailability = "starting" | "warming" | "live" | "stale" | "busy" | "unreachable" | "detached" | "removed" | "blocked";

export interface SandboxAvailabilityVisual {
    readonly label: string;
    readonly variant: StatusVariant;
    // Fill, for a mark that is a disc.
    readonly dotClass: string;
    // Ink, for a mark that is a glyph — the same reading where the shape is already carrying another fact.
    readonly inkClass: string;
}

// One label/color per state; `stale` deliberately reads as live, since a retry shorter than either threshold above
// shouldn't be visible.
export const sandboxAvailabilityVisual = (availability: SandboxAvailability): SandboxAvailabilityVisual => {
    switch (availability) {
        case "live":
        case "stale":
            return { label: t(`sandbox.availability.online`), variant: "success", dotClass: "bg-success", inkClass: "text-success" };
        case "busy":
            return { label: t(`sandbox.availability.busyCatchingUp`), variant: "neutral", dotClass: "bg-info", inkClass: "text-info" };
        case "unreachable":
            return { label: t(`sandbox.availability.notResponding`), variant: "warning", dotClass: "bg-warning", inkClass: "text-warning" };
        case "warming":
        case "starting":
            return { label: t(`sandbox.words.starting`), variant: "neutral", dotClass: "bg-subtle", inkClass: "text-subtle" };
        // Off, not broken: its machine is asleep or its container is stopped, and it says so rather than pretending
        // to be on its way up, which is what "starting" did for as long as anyone left the tab open.
        case "detached":
            return { label: t(`sandbox.words.notConnected`), variant: "neutral", dotClass: "bg-subtle", inkClass: "text-subtle" };
        case "removed":
            return { label: t(`shared.removed`), variant: "warning", dotClass: "bg-warning", inkClass: "text-warning" };
        case "blocked":
            return { label: t(`sandbox.availability.needsAttention`), variant: "warning", dotClass: "bg-warning", inkClass: "text-warning" };
    }
};

// What a sandbox on its way up answers: silence, a clean close, the edge holding no tunnel yet, or nothing failed so far.
// A refused sign-in is not a wake's to explain, whatever else is true.
const WAKING_CAUSES = new Set<string>([`network`, `timeout`, `closed`, `detached`]);
export const stillWaking = (state: ConnectionState): boolean => state.failure === undefined || WAKING_CAUSES.has(state.failure.kind);

// How long the current run of failures has lasted; 0 whenever nothing has failed.
const outageMs = (state: ConnectionState, now: number): number => (state.unavailableSince === undefined ? 0 : now - state.unavailableSince);

// The endings no amount of waiting alters, in the order they outrank each other. `removed` is a reported fact (the
// machine that deleted the container said so) or the platform's own 404; never an inference from silence.
const settledAvailability = (state: ConnectionState, removed: boolean): SandboxAvailability | undefined => {
    if (removed || state.failure?.kind === `gone`) {
        return `removed`;
    }
    return state.failure !== undefined && isBlocked(state.failure) ? `blocked` : undefined;
};

// `hiddenMs` is the part of the outage the page spent hidden or asleep: a page woken after a night has waited none of it,
// so it does not read as a long wait (useVisibleOutage in gates/useVisibleOutage.ts). `alive` is whether the diagnosis of
// this outage saw the sandbox alive (diagnosis/useDiagnosis.ts `sandboxSeemsAlive`). `waking` is whether the sandbox is
// known to be on its way up (client/sandbox/wake/sandboxWaking.ts).
//
// A WAKE IS ONE WORD (2026-12-03). Read off the clocks below alone, one ordinary wake could pass through every word this
// projection has: none while `stale`, "Not connected" once the edge's verdict was DETACHED_AFTER_MS old (a hosted wake
// takes about that long), none again when its netd's 503 replaced that verdict, "Not responding" past
// SANDBOX_QUIET_AFTER_MS, "Starting" once the stream opened, each repainting the badge, the subline and the switcher's dot.
// While a wake is known to be under way, every wait it explains is that wake, so it reads `starting` until the sandbox
// answers; the diagnosis takes over once the wake stops being expected (wake/wakeWindow.ts WAKE_FAST_RETRY_MS).
export const sandboxAvailability = (
    state: ConnectionState,
    ready: boolean,
    established: boolean,
    now: number,
    removed = false,
    hiddenMs = 0,
    alive = false,
    waking = false,
): SandboxAvailability => {
    const settled = settledAvailability(state, removed);
    if (settled !== undefined) {
        return settled;
    }
    if (state.phase === `online`) {
        return ready ? `live` : `warming`;
    }
    if (waking && stillWaking(state)) {
        return `starting`;
    }
    // Ahead of `starting`: a sandbox that never painted and is not dialled in is not starting, and saying so was the
    // difference between a dot that resolves and one that spins for as long as the tab is open.
    if (state.failure?.kind === `detached` && outageMs(state, now) - hiddenMs >= DETACHED_AFTER_MS) {
        return `detached`;
    }
    if (!established) {
        return `starting`;
    }
    const waited = outageMs(state, now) - hiddenMs;
    if (alive) {
        return waited < SANDBOX_BUSY_AFTER_MS ? `stale` : `busy`;
    }
    return waited < SANDBOX_QUIET_AFTER_MS ? `stale` : `unreachable`;
};

// Blocks only when nothing can be painted yet or the wait needs explaining; a still-warm reconnect can render a
// normal loading state instead. A removed sandbox gates whatever was painted before: a workspace kept on screen for
// files that no longer exist is worse than an empty one.
export const sandboxRequiresGate = (reachable: boolean, established: boolean, availability: SandboxAvailability): boolean =>
    availability === `blocked` || availability === `removed` || (!reachable && !established);
