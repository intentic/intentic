import { withTimeout } from "@intentic/base/async";
import { accountPreferencesWorn } from "../../app/accountPreferences";
import { track } from "../../app/analytics";
import { sleepOfSandbox } from "./wake/sandboxAnswer";
import { noteUnreachable } from "./reachability";
import { noteUsed, sandboxToOpen } from "./recentSandboxes";
import { pageLeaving } from "@intentic/ui/reload-reason";
import type { SandboxSummary } from "@intentic/api-contract";
import { ORPCError } from "@orpc/client";
import { hashKey } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import type { SandboxMode } from "@intentic/constants";
import { DESKTOP_SANDBOX_WAKES_LINK, desktopApp, openDesktopLink } from "../../app/environments/desktop";
import { removeStoredValue, storeValue } from "../../app/storage/browserStorage";
import { ACTIVE_KEY, activeSandboxId } from "../../app/storage/activeSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { SANDBOX_TRASH } from "../../lib/queryKeys";
import { optimisticUpdate } from "../../lib/optimistic";
import { apiClient } from "../../lib/useApi";
import { withConcurrency } from "../../lib/concurrency";
import { nameSandboxesFrom } from "../../lib/routes/links";
import { applyConnectionSignal, type ConnectionSignal } from "./connection";
import { connection, reachable } from "./wake/sandboxAway";
import { listedSleep, noteAnswered, noteListRead } from "./wake/sandboxWaking";
import { closeAllWakeWindows, closeWakeWindow, openWakeWindow } from "./wake/wakeWindow";
import { forgetAddress } from "../directory/deviceDirectory";
import { directMode } from "../directory/directState";
import type { LeaveOutcome } from "./leaveSandbox";
import { markBoot } from "../../app/perf/boot";
import { onceAccountEntered } from "../../lib/accounts/accountBoundary";
import { localFace } from "../../app/environments/local";
import { reloadOnHotUpdate } from "../../app/hotReload";
import { dropSandboxScope } from "./scope/perSandbox";

// Browser's view of the user's sandboxes, as a module singleton. The registry (sandbox.list) is the source of
// truth for each daemon's URL/lastSeenAt; `reachable` stays browser-owned since only this browser knows if it
// can reach the active one.

// Static key for the full list, excluded from disk by queryPersistence (rows carry connect tokens).
export const SANDBOX_LIST_KEY = [`sandbox`, `list`];

// Ids with an in-flight remove(); the queryFn filters them out since a fetch mid-teardown reads pre-delete truth.
const removing = new Set<string>();

const listed = (rows: readonly SandboxSummary[]): SandboxSummary[] => rows.filter((sandbox) => !removing.has(sandbox.id));

const sandboxListQuery = {
    queryKey: SANDBOX_LIST_KEY,
    queryFn: async (): Promise<SandboxSummary[]> => listed((await apiClient.sandbox.list()).sandboxes),
    // 30s dedups the shell's per-navigation refetch; the list only changes via local writes or a daemon announce.
    staleTime: 30_000,
};

// PINNED, HOWEVER THE ENTRY IS MADE. Nothing observes it, so the default gcTime evicts it after five idle minutes, and
// the mirror below reads an evicted list as an empty one: no active sandbox, no daemonUrl. Pinning it on the fetch alone
// (until 2026-11-25) left out an entry a write made first, which is how a window opened without the platform gets its
// list (recovery/directMode.ts seeds it, and never fetches while the platform is away): five minutes in, the open
// sandbox's logo fell back to the bare server glyph, and the next navigation found the sandbox "not on your account",
// cleared the selection and sent the reader to Home's first run.
queryClient.setQueryDefaults(SANDBOX_LIST_KEY, { gcTime: Infinity });

// THE LIST, ASKED BESIDE THE SESSION CHECK (2026-11-18). Every returning page load waited on the platform three times in
// a row: the session check, then this list (asked by the liveness loop and the shell's gate once the check had answered),
// then the first view. main.ts now has it asked with the session check, on a browser that had a sandbox open, as a read
// `ahead` of the check: a 401 when there turns out to be no session does not tear the window down. The moment the page
// enters an account (before anything that reads the user runs), the answer becomes the list's own fetch, which the reads
// after it join as they join any list fetch in flight. It is that answer only when it was made as the account entered
// (its ACCOUNT_HEADER), so no reader ever sees another account's list; otherwise the fetch asks the platform again as that
// account, the read it would have been. A page that enters nobody within the session check's own budget (signed out, the
// platform down) leaves the answer unread and the list as it was. With 150 ms between browser and platform, a returning
// load of the demo build drew its first view one round trip sooner.
const AHEAD_KEPT_MS = 10_000;

// Whose answer the early ask got, filled in by the platform client when it lands (lib/useApi.ts).
interface EarlyAnswer {
    account?: string | null;
}

/** Asks the platform for the list now, beside the session check, for the reads once an account is entered (main.ts). */
export const askListAhead = (): void => {
    // A window on a folder of this computer enters no platform account (lib/accounts/accountBoundary.ts) to check it by.
    if (directMode.value || localFace() !== undefined) {
        return;
    }
    const askedAt = Date.now();
    const answer: EarlyAnswer = {};
    const early = apiClient.sandbox.list(undefined, {
        context: {
            ahead: true,
            answeredAs: (account) => {
                answer.account = account;
            },
        },
    });
    // read by the fetch below, where a failed early ask is the platform asked again.
    early.catch(() => undefined);
    const listAhead = async (entered: string): Promise<SandboxSummary[]> => {
        // a failed early ask is no answer; the platform is asked again just below.
        const rows = (await early.catch(() => undefined))?.sandboxes;
        return listed(rows !== undefined && answer.account === entered ? rows : (await apiClient.sandbox.list()).sandboxes);
    };
    onceAccountEntered(({ id }) => {
        if (directMode.value || Date.now() - askedAt > AHEAD_KEPT_MS) {
            return;
        }
        // the reads that join this fetch own its failure; one that finds it failed asks again.
        queryClient.fetchQuery({ ...sandboxListQuery, queryFn: async () => listAhead(id) }).catch(() => undefined);
    });
};

// A QueryCache subscription, not a QueryObserver (which detaches on queryClient.clear() at logout): mirrors the
// entry into a ref so callers outside a component setup can read it synchronously.
const SANDBOX_LIST_HASH = hashKey(SANDBOX_LIST_KEY);
// the account's sandbox list, which a switch chooses from
const sandboxes = ref<SandboxSummary[]>([]);
// whether the list has answered at all, so an empty one can be told from one still on its way
const listAnswered = ref(false);
queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash === SANDBOX_LIST_HASH) {
        const read = queryClient.getQueryState<SandboxSummary[]>(SANDBOX_LIST_KEY);
        const rows = read?.data;
        // Ahead of the rows, so whoever they wake up already knows how old they are.
        noteListRead(read?.dataUpdatedAt ?? 0);
        sandboxes.value = rows ?? [];
        listAnswered.value = rows !== undefined;
    }
});
// The list an address names a sandbox among (lib/routes/links.ts): by its name and the tail of its id.
nameSandboxesFrom(sandboxes);

// Browser-owned connection state machine (see connection.ts), which crosses a switch through its own `switched` signal; the
// state itself is wake/sandboxAway.ts's.
// Single writer: every transition goes through the pure reducer so the sequencing rules live in one place.
export const signalConnection = (signal: ConnectionSignal): void => {
    connection.value = applyConnectionSignal(connection.value, signal);
    // A waking window (wake/wakeWindow.ts) ends with the wait it speeds up: a frame is the sandbox back, and a disconnect is
    // the loop that was dialling it torn down.
    if (signal.kind === `frame` && activeSandboxId.value !== undefined) {
        closeWakeWindow(activeSandboxId.value);
        noteAnswered(activeSandboxId.value, signal.at);
    } else if (signal.kind === `disconnect`) {
        closeAllWakeWindows();
    }
};

const active = computed(() => sandboxes.value.find((sandbox) => sandbox.id === activeSandboxId.value));
// The active sandbox's public URL; undefined until one is bound.
const daemonUrl = computed(() => active.value?.daemonUrl ?? undefined);

const persistActive = (id: string | undefined): void => {
    activeSandboxId.value = id;
    if (id === undefined) {
        removeStoredValue(ACTIVE_KEY);
        return;
    }
    storeValue(ACTIVE_KEY, id);
};

const openAmong = (live: readonly SandboxSummary[]): boolean => live.some((sandbox) => sandbox.id === activeSandboxId.value);

// How long a first sign-in here waits to hear which sandbox the person used last elsewhere. It is asked for the moment the
// account is entered, beside the list this waits behind, so the answer is nearly always there already.
const ACCOUNT_SAYS_MS = 1_500;

// Keeps the active selection if it still exists, else opens the sandbox the person used last on any computer, or their only
// one (recentSandboxes.ts). With several and none of them known to be it, none is open and Home asks. Shared by
// list/refresh.
const reconcileActive = async (live: SandboxSummary[]): Promise<SandboxSummary[]> => {
    if (openAmong(live)) {
        return live;
    }
    if (sandboxToOpen(live, []) === undefined) {
        // unheard in time, the account may still say it later; what this browser remembers of it is used meanwhile.
        await withTimeout(accountPreferencesWorn(), ACCOUNT_SAYS_MS).catch(() => undefined);
        // an address may have named one while this waited.
        if (openAmong(live)) {
            return live;
        }
    }
    persistActive(sandboxToOpen(live));
    return live;
};

// Loads sandboxes through the shared cache: concurrent callers coalesce to one request, and a call within
// staleTime serves from cache. Opened directly (recovery/directMode.ts), the list is the one this device remembers and
// the platform is not asked: it is down, and a navigation a minute in must not send the reader back to say so.
const list = async (): Promise<SandboxSummary[]> => {
    const rows = directMode.value ? sandboxes.value : await queryClient.fetchQuery(sandboxListQuery);
    // The sandbox list the shell's gate waits on, as the start's timeline counts it (app/perf/boot.ts; the first only).
    markBoot(`list`);
    // Asked on every navigation, so the sandbox still open then is the one the person is using.
    if (activeSandboxId.value !== undefined && openAmong(rows)) {
        noteUsed(activeSandboxId.value);
    }
    return reconcileActive(rows);
};

// Forces a fresh list past staleTime, single-flighted so overlapping callers (onboarding, invite accept,
// liveness recovery) share one round-trip.
const refresh = withConcurrency<void, SandboxSummary[]>(
    async (): Promise<SandboxSummary[]> =>
        reconcileActive(directMode.value ? sandboxes.value : await queryClient.fetchQuery({ ...sandboxListQuery, staleTime: 0 })),
    { mode: `singleFlight`, key: () => `sandbox.list` },
);

// Points the workspace at a different sandbox (persisted); liveness re-probes it, and sandboxScope/sandboxScreen
// follow the new active id.
const select = (id: string): void => {
    persistActive(id);
    noteUsed(id);
    // Asleep, hosted or on its own computer (wake/sandboxAnswer.ts): the wake is asked now rather than after the first dial fails.
    const box = sandboxes.value.find((row) => row.id === id);
    if (box !== undefined && sleepOfSandbox(box) !== undefined) {
        // wake() already recorded the refusal for the gate and sent sandbox_wake with its outcome
        void wake(id, `switch`).catch(() => undefined);
    }
};

// A write's answer, put on the cached list: the row it returned replaces its old self, or joins the list when the write
// `added` it. A list read already in flight is cancelled first, or its older answer would land after this one and put
// the row back as it was. `current` lets a write that may have been overtaken (a provision a release came after) leave
// the list to the later one.
const landOnList = async (row: SandboxSummary, { added = false, current = (): boolean => true } = {}): Promise<void> => {
    await queryClient.cancelQueries({ queryKey: SANDBOX_LIST_KEY });
    if (!current()) {
        return;
    }
    queryClient.setQueryData<SandboxSummary[]>(SANDBOX_LIST_KEY, (live = []) =>
        added ? [...live.filter((entry) => entry.id !== row.id), row] : live.map((sandbox) => (sandbox.id === row.id ? row : sandbox)),
    );
};

// Mints a new sandbox; does not make it active. /setup creates the row before the reader has agreed to
// anything, so selection moves only on announce or a successful attach.
const create = async (name: string, requestId?: string): Promise<SandboxSummary> => {
    const input: Parameters<typeof apiClient.sandbox.create>[0] = { name };
    if (requestId !== undefined) {
        input.requestId = requestId;
    }
    const sandbox = await apiClient.sandbox.create(input);
    await landOnList(sandbox, { added: true });
    return sandbox;
};

// A provision response cannot overwrite a cancellation that started after it.
const hostedChanges = new Map<string, number>();

const hostedProvision = async (sandboxId: string, token: string, mode?: SandboxMode): Promise<SandboxSummary> => {
    const version = hostedChanges.get(sandboxId);
    // The machine composes its environment from this: a hands-off sandbox is seeded hands-off at its first boot.
    const updated = await apiClient.sandbox.hostedProvision({ sandboxId, token, mode });
    await landOnList(updated, { current: () => hostedChanges.get(sandboxId) === version });
    return updated;
};

const hostedRelease = withConcurrency(
    async (sandboxId: string): Promise<SandboxSummary> => {
        hostedChanges.set(sandboxId, (hostedChanges.get(sandboxId) ?? 0) + 1);
        const updated = await apiClient.sandbox.hostedRelease({ sandboxId });
        await landOnList(updated);
        return updated;
    },
    { mode: `singleFlight`, key: (sandboxId) => sandboxId },
);

// Wakes a sleeping sandbox on a network-shaped connection failure, from any path that lands on it. A hosted one is
// started by the platform; one on its owner's own machine is asked for, and that machine's keeper starts it when it
// next asks (2026-10-10: a keeper puts an unused local sandbox to sleep). Two refusals are kept and shown rather than
// swallowed: PAYMENT_REQUIRED (spent hours) and FORBIDDEN (the owner's hosted lane is switched off); everything else is
// a wait.
const WAKE_THROTTLE_MS = 60_000;
// A request that never woke the machine gets another chance on the connection loop's next attempt after this pause.
const WAKE_RETRY_MS = 5_000;
// A definitive refusal stands until something changes on the platform, so the automatic ask waits this long after one.
// Asked again a minute later, a tab left open overnight on a sandbox out of hours sent 722 wakes in 16 hours (PostHog,
// 2026-11-27). A press of Retry and a switch to the sandbox still ask at once, and so does a failed dial once the reader
// comes back to the window, which is where a plan bought in another tab returns them.
const WAKE_REFUSED_MS = 10 * 60_000;
const wakeAfter = new Map<string, number>();
export type WakeRefusalKind = "hours" | "suspended";
// The sandbox whose last wake the platform refused, why, and in the platform's own words.
// a refused wake, stamped with the sandbox it names
const wakeRefused = ref<{ readonly sandboxId: string; readonly kind: WakeRefusalKind; readonly message: string } | undefined>(undefined);
const refusalKind = (outcome: unknown): WakeRefusalKind | undefined => {
    if (!(outcome instanceof ORPCError)) {
        return undefined;
    }
    return outcome.code === `PAYMENT_REQUIRED` ? `hours` : outcome.code === `FORBIDDEN` ? `suspended` : undefined;
};
const recordWake = (sandboxId: string, outcome: unknown): void => {
    const kind = refusalKind(outcome);
    if (kind !== undefined && outcome instanceof ORPCError) {
        wakeRefused.value = { sandboxId, kind, message: outcome.message };
        return;
    }
    if (wakeRefused.value?.sandboxId === sandboxId && outcome === undefined) {
        wakeRefused.value = undefined;
    }
};
// In the desktop app, a wake the platform took for a sandbox on its owner's own computer is collected on this computer at
// once, in case that is where it sleeps (sandbox_wakes.rs in the app): the keeper there would collect it on its next
// poll, up to fifteen seconds of the wait. A sandbox asleep on another computer costs the app one look at its own.
const collectWakeHere = (box: SandboxSummary | undefined): void => {
    if (box !== undefined && box.hosted === null && desktopApp()?.sandboxWakes === true) {
        openDesktopLink(DESKTOP_SANDBOX_WAKES_LINK);
    }
};
watch(
    () => [active.value?.id, connection.value] as const,
    ([id, state]) => {
        if (id === undefined || state.failure === undefined) {
            return;
        }
        // A sleeping machine's causes: silence, or the edge saying it holds no tunnel for it. A 403 or a missing address
        // is not a sleeping machine.
        const asleep = [`network`, `timeout`, `closed`, `detached`] as const;
        if (!(asleep as readonly string[]).includes(state.failure.kind)) {
            return;
        }
        // A page on its way out cut that stream itself: nothing went to sleep, and a wake asked now would be for nobody.
        if (Date.now() < (wakeAfter.get(id) ?? 0) || pageLeaving()) {
            return;
        }
        const box = active.value;
        if (box !== undefined) {
            noteUnreachable(box, {
                failure: state.failure.kind,
                back: () => activeSandboxId.value === id && connection.value.onlineSince !== undefined,
            });
        }
        // wake() already recorded the refusal for the gate and sent sandbox_wake with its outcome
        void wake(id, `switch`).catch(() => undefined);
    },
);
// A sandbox switched away from is no longer dialled, so a waking window it had closes with it.
watch(activeSandboxId, (_id, previous) => {
    if (previous !== undefined) {
        closeWakeWindow(previous);
    }
});
// A manual retry crosses the same platform gate as selection, and keeps its refusal in the active gate.
const requestWake = withConcurrency<{ sandboxId: string; source: `retry` | `switch` }, void>(
    async ({ sandboxId, source }) => {
        wakeAfter.set(sandboxId, Date.now() + WAKE_THROTTLE_MS);
        try {
            const { asleep } = await apiClient.sandbox.wake({ sandboxId });
            const box = sandboxes.value.find((candidate) => candidate.id === sandboxId);
            // Taken, so the sandbox is due back within seconds: the connection loop redials it every second until it answers
            // (wake/wakeWindow.ts), whether this ask came from a failure (above) or from selecting one asleep (select).
            // Whether it slept is the platform's word; one from before it said so leaves the list's.
            // Only for the sandbox the loop dials, and not one whose stream already proved itself while the ask was out: a
            // list that still said asleep, or a box that came back on its own (2026-10-19).
            if (activeSandboxId.value === sandboxId && connection.value.onlineSince === undefined) {
                openWakeWindow(sandboxId, Date.now(), asleep ?? (box !== undefined && listedSleep(box) !== undefined));
            }
            recordWake(sandboxId, undefined);
            collectWakeHere(box);
            track(`sandbox_wake`, { source, outcome: `success` });
        } catch (error) {
            // No wake was accepted: a network error or 5xx must not leave the machine asleep for the successful wake's
            // whole cooldown. A definitive refusal (the hours/suspension gate below) waits longer than that cooldown.
            if (refusalKind(error) !== undefined) {
                wakeAfter.set(sandboxId, Date.now() + WAKE_REFUSED_MS);
            } else if (!(error instanceof ORPCError) || error.status >= 500) {
                wakeAfter.set(sandboxId, Date.now() + WAKE_RETRY_MS);
            }
            recordWake(sandboxId, error);
            track(`sandbox_wake`, { source, outcome: refusalKind(error) ?? `error` });
            throw error;
        }
    },
    { mode: `singleFlight`, key: ({ sandboxId }) => sandboxId },
);
const wake = (sandboxId: string, source: `retry` | `switch`): Promise<void> => requestWake({ sandboxId, source });
// Back at the window, the reader may have bought the hours in the tab the plan's checkout opened: the next failed dial asks
// again rather than waiting out the refusal's pause.
globalThis.document?.addEventListener(`visibilitychange`, () => {
    const refused = wakeRefused.value;
    if (document.visibilityState === `visible` && refused !== undefined) {
        wakeAfter.delete(refused.sandboxId);
    }
});

// The ACTIVE sandbox's last refused wake, if its last wake was refused.
const activeWakeRefused = computed(() =>
    wakeRefused.value !== undefined && wakeRefused.value.sandboxId === active.value?.id ? wakeRefused.value : undefined,
);

// Renames, re-logos and/or recolours a sandbox (owner or Full access; `null` clears a logo or a colour). Named explicitly
// rather than taken from the active selection, since the two can differ mid-reconcile.
const update = async (sandboxId: string, input: { name?: string; image?: string | null; color?: string | null }): Promise<SandboxSummary> => {
    const updated = await apiClient.sandbox.update({ sandboxId, ...input });
    await landOnList(updated);
    return updated;
};

// Points a sandbox at a URL it runs behind and makes it active; the platform stamps lastSeenAt like an announce.
const attach = async (id: string, url: string): Promise<void> => {
    const updated = await apiClient.sandbox.attach({ sandboxId: id, daemonUrl: url });
    await landOnList(updated);
    persistActive(updated.id);
};

// Pins a sandbox whose home is another platform to its s2s identity here, on its signed consent, so this platform's
// directory takes its card (models/contacts/listedOn.ts); the row comes back saying so (`identityPinned`).
const pinIdentity = async (input: Parameters<typeof apiClient.sandbox.pinIdentity>[0]): Promise<SandboxSummary> => {
    const updated = await apiClient.sandbox.pinIdentity(input);
    await landOnList(updated);
    return updated;
};

// Removes a sandbox from this account: an owner drops the row and its tunnel, a member leaves (leaveSandbox: the
// sandbox's own member list first, then the row), and says how the sandbox's side went. Local containers keep running.
const remove = async (id: string): Promise<LeaveOutcome | undefined> => {
    const previous = queryClient.getQueryData<SandboxSummary[]>(SANDBOX_LIST_KEY);
    const target = previous?.find((sandbox) => sandbox.id === id);
    if (target === undefined) {
        return undefined;
    }
    let left: LeaveOutcome | undefined;
    // Drops the row optimistically, inside the call and before its first await, so the switcher's synchronous check sees
    // it gone this tick; a failed removal restores the pre-drop rows, `removing` cleared first so the row can come back.
    removing.add(id);
    const removal = optimisticUpdate<SandboxSummary[], unknown>(
        SANDBOX_LIST_KEY,
        (live) => live.filter((sandbox) => sandbox.id !== id),
        async () => {
            if (target.tier === `owner`) {
                await apiClient.sandbox.delete({ sandboxId: id });
                // It is in the account's trash now: every list pointing there counts it from this moment.
                void queryClient.invalidateQueries({ queryKey: SANDBOX_TRASH.every });
                return;
            }
            // Loaded here and not at the top: the leave goes through the session client, which imports this module's
            // neighbours, so a static import would close a cycle (the editor-boundaries check names it).
            left = await (await import(`./leaveSandbox`)).leaveSandbox(target);
        },
        { onRollback: () => removing.delete(id), client: queryClient },
    );
    if (activeSandboxId.value === id) {
        persistActive(sandboxToOpen(queryClient.getQueryData<SandboxSummary[]>(SANDBOX_LIST_KEY) ?? []));
    }
    await removal;
    removing.delete(id);
    // What this window kept for it by id (scope/perSandbox.ts) is no reader's any more.
    dropSandboxScope(id);
    // Removed on purpose, so not something to offer back if a later list lacks it (recovery/deviceDirectory.ts).
    if (target.daemonUrl !== null) {
        forgetAddress(target.daemonUrl);
    }
    return left;
};

export function useSandbox() {
    return {
        sandboxes,
        listAnswered,
        activeSandboxId,
        active,
        daemonUrl,
        connection,
        reachable,
        activeWakeRefused,
        list,
        refresh,
        select,
        wake,
        create,
        hostedProvision,
        hostedRelease,
        update,
        attach,
        pinIdentity,
        remove,
    };
}

// One sandbox list, active selection and connection per window: a hot update that re-ran this module would hand the
// components it re-renders an empty list (no active sandbox, an empty rail) while the router keeps the old one
// (hotReload.ts).
reloadOnHotUpdate(import.meta.hot);
