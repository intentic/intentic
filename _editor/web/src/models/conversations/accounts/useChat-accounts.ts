import { providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { loopDoors } from "@intentic/sandbox-contract/models/agent-catalog";
import { NATIVE_PROVIDERS, type NativeProvider, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { PlanLimitsHeld } from "@intentic/sandbox-contract/contracts/usage.contract";
import type { UsageAccount } from "@intentic/sandbox-contract/schemas/providers/usage";
import { sandboxRef, sandboxShallowRef, sandboxScopeGuard, sandboxValue } from "@intentic/extension-api";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { reloadOnHotUpdate } from "../../../app/hotReload";
import {
    accountsLoaded,
    providerAccounts,
    providerRefusals,
    providerSwitchOffs,
    setCapacitySnapshot,
    translatorAccounts,
} from "../../providers/providerAccounts";
import { endpointProviders } from "../../providers/providerCatalog";
import { rememberedHarnessFor, rememberedProviderFor, turnDefaults } from "../run/turnDefaults";
import { accessKnown, firstReadyProvider, hasSignIn, providerReadyOn, runningHarness } from "../../providers/access";
import { myAiAccounts } from "../../providers/aiReach";
import type { Conversation } from "../session/conversation";
import { homeBesideTabs, openChats } from "../tabs/openChats";
import { loadActiveProviderModels, loadRunnableProviders, loadProviderCommands, readOrKeep } from "./useChat-catalog";
import { orRefusal, SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { advertisesRoute, computerAgents } from "../../../client/sandbox/useDaemonRoutes";

// An unseeded provider key (an ACP agent, which owns its own credentials) simply has no account list.
export const accountsOf = (target: AgentProvider): readonly OauthAccount[] => providerAccounts.value[target] ?? [];
// The manage card's accounts, which follow the card's own provider rather than any conversation's.
export const managedAccounts = computed<readonly OauthAccount[]>(() => accountsOf(managedProvider.value));

// Providers with no native account, authenticating only through the translator's subscription. Grok is excluded by its
// `ownSignInLoop` (OpenCode holds its xAI sign-in), and so is any whose own CLI loop signs in through a door of its own
// (Kimi CLI): both hold both, and which one gates depends on the harness.
export const subscriptionOnly = (p: AgentProvider): p is KeyedProvider =>
    providerTraits(p)?.ownSignInLoop === undefined && providerSpec(p)?.auth.kind === `translator` && loopDoors(p).length === 0;

// Where the card was when the last sandbox's scope ended; unset until the first switch.
let cardWas: AgentProvider | undefined;

// Provider the manage/connect card acts on; decoupled from the active conversation's own provider. Each sandbox opens
// the card on the user's remembered pick, but only where that is a provider it can connect; else it stays put.
export const managedProvider = sandboxRef<AgentProvider>(
    () => {
        const picked = turnDefaults.provider.value;
        return picked !== undefined && hasSignIn(picked) ? picked : (cardWas ?? rememberedProviderFor());
    },
    (previous) => {
        cardWas = previous;
    },
);

// Per-account token/cost totals, keyed by account id; loaded when the manage card opens.
export const accountUsage = sandboxShallowRef<Record<string, UsageAccount>>(() => ({}));
// Whether the usage read has landed, separately from connections; surfaces hold a placeholder until
// it flips.
export const usageLoaded = sandboxRef(() => false);
// A failed read leaves it unflipped: flipped anyway, every row would read "no turns yet" about an account with history.
export const loadUsage = (): Promise<void> =>
    readOrKeep(sandboxRpc.system.usage(), (body) => {
        accountUsage.value = Object.fromEntries(body.accounts.map((usage) => [usage.account, usage]));
        usageLoaded.value = true;
    });

// Only points the card at a provider; never starts a handshake (that's startConnect/connectTranslator).
// A live handshake elsewhere is not cancelled by switching tabs.
export const setManagedProvider = (target: AgentProvider): void => {
    managedProvider.value = target;
};

// Key of the sign-in step on its way to the sandbox (provider id, or translatorKey for a subscription): one at a time.
export const accountBusy = sandboxRef<string | undefined>(() => undefined);

// The accounts being disconnected now (account id, or translatorKey for a subscription), each its own: several go side by
// side with only their rows' buttons spinning, and none holds a sign-in back.
export const disconnecting = sandboxShallowRef<ReadonlySet<string>>(() => new Set());

/** Runs one account's disconnect with its key in `disconnecting`. */
export const whileDisconnecting = async (key: string, leave: () => Promise<void>): Promise<void> => {
    const current = sandboxScopeGuard();
    disconnecting.value = new Set(disconnecting.value).add(key);
    try {
        await leave();
    } finally {
        if (current()) {
            disconnecting.value = new Set([...disconnecting.value].filter((other) => other !== key));
        }
    }
};

export const refreshTranslatorAccounts = (): Promise<void> =>
    readOrKeep(sandboxRpc.translator.accounts(), (listing) => {
        translatorAccounts.value = listing;
    });

// Every refusal on file per provider; the observed counterpart to the polled account snapshots. The switch-offs ride
// with them.
const refreshProviderRefusals = (): Promise<void> =>
    readOrKeep(sandboxRpc.agent.refusals(), (body) => {
        providerRefusals.value = body.refusals;
        providerSwitchOffs.value = body.switchOffs;
    });

// Every provider's capacity as the daemon judges it now (usage.capacity), for the verdict door to read in place of the
// four reads above. Only where the hello names the route: a folder on this computer judges none, and the door then reads
// those four.
export const refreshCapacity = (): Promise<void> =>
    advertisesRoute(`usage.capacity`) ? readOrKeep(sandboxRpc.usage.capacity(), setCapacitySnapshot) : Promise.resolve();

// `error` carries connection/account errors only; per-turn chat errors live on each Conversation.
export const error = sandboxRef<string | null>(() => null);
const hasAccount = (target: AgentProvider): boolean => accountsOf(target).length > 0;
export const claudeConnected = computed(() => hasAccount(`claude`));

// Repoints fresh, unstarted conversations to a working provider once accountsLoaded confirms nothing
// can send, and again when the person's own AI accounts land (aiReach.ts): a chat born on one they may not spend moves
// onto one they may before anything is typed into it. Those are read only once the picture is known, which is when this
// acts at all, so importing this module asks nothing of the daemon by itself.
// A chat that comes on screen once all of that is known (Home's, opened again) is looked at as it arrives.
watch([providerAccounts, translatorAccounts, accessKnown, endpointProviders, () => (accessKnown.value ? myAiAccounts() : undefined), homeBesideTabs], () => {
    // On this computer, computerSignIn.ts seats unsent drafts once every harness's sign-in and models land, and keeps
    // a signed-out harness selected so the reader can sign into another account.
    if (!accessKnown.value || computerAgents.value) {
        return;
    }
    for (const conversation of openChats.value) {
        if (conversation.session.value !== undefined || conversation.begun.value) {
            continue;
        }
        // Returns from an app-chosen fallback once its provider is ready again, on the loop it comes back to; only chats
        // this pass moved qualify.
        const from = conversation.selection.movedFrom.value?.provider;
        if (from !== undefined && providerReadyOn(from, runningHarness(from, rememberedHarnessFor(from)))) {
            conversation.selection.apply({ kind: `restoreProvider` });
            continue;
        }
        if (providerReadyOn(conversation.selection.provider.value, conversation.selection.harness.value)) {
            continue;
        }
        const fallback = firstReadyProvider();
        if (fallback) {
            // repointProvider, not selectProvider: an app-forced move says nothing about what the user wants next
            // time.
            conversation.selection.apply({ kind: `repointProvider`, provider: fallback });
        }
    }
});

// Add a freshly-connected account to its provider's list. A reconnect lands on the same account id (the daemon's one
// connect rule, account-identity.ts), so every chat pinned to it carries on without being moved here; what a connect does
// for them is let the queues it was holding go.
export const addAccount = (target: AgentProvider, added: OauthAccount): void => {
    const existing = accountsOf(target).filter((a) => a.id !== added.id);
    providerAccounts.value = { ...providerAccounts.value, [target]: [...existing, added] };
    for (const conversation of openChats.value) {
        if (conversation.selection.provider.value === target) {
            void conversation.turn.resume();
        }
    }
};

// Whether a conversation has run anywhere: the daemon has it on record, or this window holds its session. A chat that
// has not can be pointed at any account, since nothing runs anywhere yet; one that has is moved only by a person.
const hasRun = (conversation: Conversation): boolean =>
    conversation.registered.value || conversation.session.value !== undefined;

// For chats that have not run: pinned to an account the list no longer has, they go back to
// auto, for the daemon to place by serviceability. No "switched to…" divider: nothing ran on the pick. A chat that has
// run keeps its pin: which account it goes on is its person's call, and its next turn is refused saying so rather than
// landing on whichever account happens to be left (harness-credentials.ts).
const repointStranded = (target: AgentProvider, live: readonly OauthAccount[]): void => {
    // An empty list is not a verdict on anyone's pick: a read that came back with nothing leaves every pin alone.
    if (live.length === 0) {
        return;
    }
    for (const conversation of openChats.value) {
        const pin = conversation.selection.account.value;
        if (
            conversation.selection.provider.value === target &&
            pin !== undefined &&
            !live.some((entry) => entry.id === pin) &&
            !hasRun(conversation)
        ) {
            conversation.selection.apply({ kind: `set`, picks: { account: undefined } });
        }
    }
};

// Pulls a provider's account list and keeps the selection valid; the single reader of `accounts.accounts`. Throws on
// failure, since a daemon that didn't answer is not the same as an empty account list.
// Never asks the daemon to re-measure: a forced read is one sweep across every provider (readConnections), not
// one per list. The account routes name a native provider; any other id is the daemon's to refuse.
export const refreshAccounts = async (target: AgentProvider): Promise<OauthAccount[]> => {
    const current = sandboxScopeGuard();
    const list = (await sandboxRpc.accounts.accounts({ provider: target as NativeProvider })).accounts;
    // Another sandbox's accounts: this one's list is its own read's to fill.
    if (!current()) {
        return list;
    }
    // Seeds the shared usage map as this list lands, so headroom shows immediately, not after the next turn.
    providerAccounts.value = { ...providerAccounts.value, [target]: list };
    // The remembered pick is never rewritten from a list; every reader resolves it against the live list already.
    repointStranded(target, list);
    return list;
};

// Accounts a provider is rate-limiting, from the last forced re-measure: which readings could not move, and when
// they can. Empty after a press that read everything, so a surface can state either outcome.
export const heldAccounts = sandboxRef<readonly PlanLimitsHeld[]>(() => []);

// Reads every connection (accounts and translator subscriptions) as one call, since to a user they're
// one question. `accountsLoaded` flips only once a real read lands; the translator read is excluded
// since it swallows its own failure.
// Asks the daemon to re-measure and says what it could not read. Forced, it measures even a reading taken a moment ago
// and is worth waiting for; unforced it is the same question a screen asks on arrival, and answers from the sweep
// already due. Held accounts come back either way: a number that cannot move must not need a press to explain itself.
const readPlanLimits = async (force: boolean): Promise<void> => {
    const current = sandboxScopeGuard();
    const refreshed = await sandboxRpc.usage.refreshPlanLimits({ force }).catch(() => undefined);
    // Only on an answer: a daemon that didn't reply hasn't withdrawn the accounts it last said were held.
    if (refreshed !== undefined && current()) {
        heldAccounts.value = refreshed.held;
    }
};

/** Asks for whatever reading has gone old, as a screen does on arrival: free to call on a passing press, since the daemon
 *  holds every account to its own read budget, and what it reads arrives on the event stream. */
export const freshenPlanLimits = (): Promise<void> => readPlanLimits(false);

const readConnections = async (force: boolean): Promise<void> => {
    const current = sandboxScopeGuard();
    // Forced: one route re-measures every connection first, past the freshness bound a background sweep is held to.
    if (force) {
        // A press that lands on a rate-limited account changes no number, so what it could not read is kept and said.
        await readPlanLimits(true);
    }
    const natives = NATIVE_PROVIDERS.filter((target) => !subscriptionOnly(target));
    // Started with the lists and awaited after the gate: unforced it holds for the daemon's sweep, and its own answer
    // lands on `heldAccounts` whenever it arrives.
    const limits = force ? undefined : readPlanLimits(false);
    const runnable = loadRunnableProviders();
    const [reads] = await Promise.all([
        Promise.allSettled(natives.map((target) => refreshAccounts(target))),
        refreshTranslatorAccounts(),
        refreshProviderRefusals(),
        refreshCapacity(),
        // The daemon's own readiness rides with the account lists rather than only with the catalogs: the two answer
        // one question, and a disconnect that moved one and not the other would leave a gone account reading ready.
        runnable.ready,
        // A press let go what refusals had taken off a plan (usage.routes.ts), so the open chat's model list is read
        // again for a model the plan now includes; every other list is read when its picker opens.
        force ? loadActiveProviderModels() : undefined,
    ]);
    if (reads.some((read) => read.status === `fulfilled`) && current()) {
        accountsLoaded.value = true;
    }
    // Endpoint catalogs are `endpointsLoaded`'s to wait on, not this gate's.
    await Promise.all([runnable.settled, limits]);
};

// The unforced read in flight, joined by concurrent mounters; a forced read is never joined, and neither is the
// outgoing sandbox's.
const connectionsInFlight = sandboxValue<Promise<void> | undefined>(() => undefined);

export const refreshConnections = (force = false): Promise<void> => {
    if (force) {
        return readConnections(true);
    }
    const current = sandboxScopeGuard();
    connectionsInFlight.value ??= readConnections(false).finally(() => {
        if (current()) {
            connectionsInFlight.value = undefined;
        }
    });
    return connectionsInFlight.value;
};

// Everything daemon-owned the chat needs, read on the reachable seam. Exported for sandboxScope,
// which re-runs it whenever the active daemon becomes reachable.
export const loadAccountStatus = async (): Promise<void> => {
    await Promise.all([
        // Which accounts and subscriptions this sandbox is signed in with, the gate every provider surface reads.
        // Carries the runnable list (ACP agents, endpoints, native readiness) with it: one question, one read.
        refreshConnections(),
        // Model lists are daemon-owned too; the open chat's loads on the same reachable seam, so its composer can name
        // the model it will send on. The other providers' lists are the picker's to fetch when it opens.
        loadActiveProviderModels(),
        // Claude only, for a populated `/` popover on open; other providers load via ensureProviderCommands.
        loadProviderCommands(`claude`),
    ]);
};

// Swaps one account in place, leaving order and selection alone; unlike addAccount, which appends and
// selects.
const replaceAccount = (target: AgentProvider, next: OauthAccount): void => {
    providerAccounts.value = {
        ...providerAccounts.value,
        [target]: accountsOf(target).map((entry) => (entry.id === next.id ? next : entry)),
    };
};

// Renames the display name only, applied optimistically then reconciled against the daemon's answer
// on response. Doesn't use `accountBusy`, which gates sign-ins, not renames.
// THROWS rather than posting to `error`: the row that asked is holding an open field, and a sentence beside that
// field beats a notice at the top of the section, over a list where every row looks alike.
// Names its provider: Sandbox ▸ Models lists every provider's accounts at once, so the managed one is only a default.
export const renameAccount = async (id: string, label: string, target: AgentProvider = managedProvider.value): Promise<void> => {
    const typed = label.trim();
    const current = accountsOf(target).find((entry) => entry.id === id);
    if (current === undefined) {
        return;
    }
    if (typed !== ``) {
        replaceAccount(target, { ...current, label: typed });
    }
    let renamed: OauthAccount | SandboxHttpError;
    try {
        renamed = await orRefusal(sandboxRpc.accounts.rename({ provider: target as NativeProvider, id, label: typed }));
    } catch (unanswered) {
        replaceAccount(target, current);
        throw new Error(t(`chat.chatAccounts.renameUnreachable`), { cause: unanswered });
    }
    if (renamed instanceof SandboxHttpError) {
        // A 404 means the row is gone elsewhere; re-read rather than restore a name onto a dead account.
        if (renamed.status === 404) {
            await refreshAccounts(target).catch(() => replaceAccount(target, current));
            throw new Error(t(`chat.chatAccounts.noLongerConnected`));
        }
        replaceAccount(target, current);
        throw new Error(t(`chat.chatAccounts.renameFailed`, { reason: renamed.message }), { cause: renamed });
    }
    replaceAccount(target, renamed);
};

// Disconnect one account by id; drop it from the list and fix the selection. A refused disconnect keeps the row: the account
// is still signed in, and a list without it would say otherwise.
export const disconnect = async (id: string, target: AgentProvider = managedProvider.value): Promise<void> => {
    error.value = null;
    const current = sandboxScopeGuard();
    try {
        await whileDisconnecting(id, async () => {
            await sandboxRpc.accounts.disconnect({ provider: target as NativeProvider, id });
        });
    } catch (caught) {
        if (current()) {
            error.value = messageOr(caught, t(`chat.chatAccounts.disconnectFailed`));
        }
        return;
    }
    // The account was the box left behind's: this box's list and picks never held it.
    if (!current()) {
        return;
    }
    const remaining = accountsOf(target).filter((entry) => entry.id !== id);
    providerAccounts.value = { ...providerAccounts.value, [target]: remaining };
    // The chats that were running on it move on too, rather than holding an id nothing can serve.
    repointStranded(target, remaining);
};

// A singleton per window; a hot update re-running this module would mint a second account record.
reloadOnHotUpdate(import.meta.hot);
