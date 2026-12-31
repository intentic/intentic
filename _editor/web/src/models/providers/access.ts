import { providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { accessFor, accountServesLoop, loopOnSubscription, loopsSignInApart, loopSignedIn, type ProviderSignIns, signedInHarness } from "@intentic/sandbox-contract/models/agent-catalog";
import { type AccessKind, NATIVE_PROVIDERS, type ProviderAccess, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentHarness, AgentLoop, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { type KeyedProvider, KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { computerAgents } from "../../client/sandbox/useDaemonRoutes";
import { computerHarness, computerHarnesses, harnessesListed } from "./computer/computerHarnesses";
import { accountsLoaded, providerAccounts, translatorAccounts } from "./providerAccounts";
import { requirementWords, runsWords } from "./providerWords";
import { acpProviders, endpointProviders, endpointsLoaded, isLocalModelProvider, nativeReady, writesText } from "./providerCatalog";
import { offeredHarness, offeredLoops, selectedLoop } from "./offeredLoops";
import { providerWithheld } from "./aiReach";

// Whether a provider can actually run, and what unlocks it: one rule, read by every surface that offers a
// provider (picker, connect gate, account panel). A catalog always has rows (every provider seeds a floor
// model), so having rows says nothing about readiness.

export interface ProviderAccessState {
    // Whether this sandbox can run a turn on this provider right now (connected), whoever is asking.
    readonly ready: boolean;
    // Whether the signed-in person may not run on it at all (aiReach.ts): connected or not, the way on is another model
    // or the owner's grant, never Connect.
    readonly withheld: boolean;
    // Undefined for an ACP agent or endpoint: both carry their own credential, nothing left to connect.
    readonly access: ProviderAccess | undefined;
    // Whether any connected account of this provider has a credential that can no longer be refreshed.
    readonly needsReauth: boolean;
}

const accountsOf = (provider: AgentProvider) => providerAccounts.value[provider] ?? [];
const isAcp = (provider: AgentProvider): boolean => acpProviders.value.some((agent) => agent.id === provider);
const isEndpoint = (provider: AgentProvider): boolean => endpointProviders.value.some((endpoint) => endpoint.id === provider);
// On this computer (local/agents/), every provider is a coding agent running with its own stored login, never a
// sandbox's translator subscription; computerHarnesses is the single rule for whether it can run.
const computerReady = (provider: AgentProvider): boolean => computerHarness(provider)?.standing === `ready`;

// Mirrors the daemon's own gate (agent.routes): keyed on how the credential is held (ProviderSpec.auth), not
// which provider. Grok alone is served both ways; `providerReadyOn` narrows to one harness.
export const providerReady = (provider: AgentProvider): boolean => {
    if (computerAgents.value) {
        return computerReady(provider);
    }
    const spec = providerSpec(provider);
    if (spec?.auth.kind === `translator`) {
        const routed = translatorAccounts.value[provider as KeyedProvider].length > 0;
        // Grok's native xAI account counts too: the question is whether this provider can run at all.
        return routed || accountsOf(provider).length > 0;
    }
    // Everything else needs a stored account; an endpoint or installed ACP agent is ready just by existing.
    // `nativeReady` is the daemon's own answer to the same question, and the only one a reader gets who may drive a
    // turn but not read /accounts: without it a guest is told to connect a provider the box is already signed into.
    return accountsOf(provider).length > 0 || nativeReady.value.includes(provider) || isAcp(provider) || isEndpoint(provider);
};

// The credential a loop actually spends. CLI doors have their own native login; Grok's OpenCode entry
// holds xAI OAuth. The other translator loops (including Gemini on OpenCode) share a subscription pool.
// On this computer there is no translator: every harness spends its own stored sign-in.
export const subscriptionProviderOn = (provider: AgentProvider, harness: AgentHarness): KeyedProvider | undefined => {
    if (computerAgents.value || !loopOnSubscription(provider, selectedLoop(offeredLoops(provider), harness))) {
        return undefined;
    }
    const keyed = KeyedProviderSchema.safeParse(provider);
    return keyed.success ? keyed.data : undefined;
};

const signInsHeld = (provider: AgentProvider): ProviderSignIns => {
    const keyed = KeyedProviderSchema.safeParse(provider);
    return { accounts: accountsOf(provider), subscriptions: keyed.success ? translatorAccounts.value[keyed.data].length : 0 };
};

/** The loop a turn asked for on `harness` runs on here: that one, or, where only another of the provider's loops is signed
 *  in (Grok Build for a chat on Grok's own loop), the one that is. The daemon settles a turn by the same rule
 *  (agent-catalog.ts signedInHarness), so a chat is drawn on the loop its next turn takes. */
export const runningHarness = (provider: AgentProvider, harness: AgentHarness): AgentHarness => {
    const offered = offeredLoops(provider);
    return offeredHarness(offered, signedInHarness(provider, harness, signInsHeld(provider), offered));
};

/** The loop a turn on this one sign-in runs on: the one asked for where it spends that credential, else another of the
 *  provider's that does (a Grok Build login is spent by Grok Build alone). No account named is the translator's subscription. */
export const harnessForSignIn = (provider: AgentProvider, harness: AgentHarness, account: string | undefined): AgentHarness => {
    const offered = offeredLoops(provider);
    const held: ProviderSignIns =
        account === undefined ? { accounts: [], subscriptions: 1 } : { accounts: accountsOf(provider).filter((entry) => entry.id === account), subscriptions: 0 };
    return offeredHarness(offered, signedInHarness(provider, harness, held, offered));
};

/** Whether this loop is the one thing missing: its provider is signed in for another of its loops and not for this one. */
export const loopSignedOut = (provider: AgentProvider, loop: AgentLoop): boolean => {
    if (computerAgents.value) {
        return false;
    }
    const held = signInsHeld(provider);
    return loopsSignInApart(provider) && !loopSignedIn(provider, loop, held) && offeredLoops(provider).some((other) => loopSignedIn(provider, other, held));
};

// Whether a turn on this provider can be sent by the signed-in person: connected here, able to write, and theirs to spend. The question
// every surface that offers a provider to RUN on asks (the picker's order and fold, a new chat's seed, "anything else to
// run"); `providerReady` stays the connection's own answer, which Sandbox ▸ Models and the connect gates read.
export const providerRunnable = (provider: AgentProvider): boolean => providerReady(provider) && writesText(provider) && !providerWithheld(provider);

// Whether this conversation's selection can send: the loop's credential is connected, and the provider is the person's.
// Asked of the loop a turn runs on (runningHarness), which a conversation's selection already answers with.
// On this computer there is no translator and one loop per harness: Codex and Gemini sign in natively into
// `providerAccounts`, so asking `translatorAccounts` left their Send disabled ("Model not connected") after sign-in.
export const providerReadyOn = (provider: AgentProvider, harness: AgentHarness): boolean => {
    if (computerAgents.value) {
        return computerReady(provider);
    }
    if (providerWithheld(provider)) {
        return false;
    }
    const subscription = subscriptionProviderOn(provider, harness);
    if (subscription !== undefined) {
        return translatorAccounts.value[subscription].length > 0;
    }
    if (providerSpec(provider)?.auth.kind === `translator`) {
        const loop = selectedLoop(offeredLoops(provider), harness);
        return accountsOf(provider).some((account) => accountServesLoop(provider, loop, account));
    }
    return providerReady(provider) && writesText(provider);
};

/**
 * Whether a composer on this selection offers its Send. An account list nobody has read yet is no evidence of a missing
 * account: a page opened while the sandbox was busy greyed Send with "Connect a model" over a chat that had one
 * (2026-12-27). Until it is read a send goes, and the sandbox, which knows, answers it.
 */
export const maySendOn = (provider: AgentProvider, harness: AgentHarness): boolean =>
    providerReadyOn(provider, harness) || (!accessKnown.value && !providerWithheld(provider));

// The one ladder anything falls down when the provider it wanted cannot run: a connected account first, then a vendor's API
// key or a model server elsewhere. Shared by the seed a new conversation is born on and the watcher that repoints an open
// one, so a chat is never born on a provider it would be moved off a beat later: that beat was the "connect a model" state
// flashing over a usable chat. Runnable, not merely connected: a chat born on a provider the person may not spend would
// only be refused at its send. A local model is not on it: it runs when somebody picks it, never as a stand-in.
export const firstReadyProvider = (): AgentProvider | undefined => {
    if (computerAgents.value) {
        return computerHarnesses.value.find((harness) => harness.standing === `ready`)?.id;
    }
    return (
        NATIVE_PROVIDERS.find((provider) => providerRunnable(provider)) ??
        endpointProviders.value.map((endpoint) => endpoint.id).find((id) => !isLocalModelProvider(id) && providerRunnable(id))
    );
};

const anyProvider = (answers: (provider: AgentProvider) => boolean): boolean =>
    computerAgents.value
        ? computerHarnesses.value.some((harness) => answers(harness.id))
        : NATIVE_PROVIDERS.some(answers) || endpointProviders.value.some((endpoint) => answers(endpoint.id)) || acpProviders.value.some((agent) => answers(agent.id));

// Whether the signed-in person can run anything here: a connected account of theirs, an endpoint or an
// installed agent they may use. The question a chat with nothing to send on asks first, since its answer decides whether
// another model is the way on (something else can run) or connecting one is (nothing can).
export const anyProviderReady = (): boolean => anyProvider(providerRunnable);

// Whether something other than `provider` can run for the signed-in person: where every account of one provider is
// refused, picking a model elsewhere is the way on that needs nobody else (accessWall.ts).
export const anotherProviderReady = (provider: AgentProvider): boolean => anyProvider((other) => other !== provider && providerRunnable(other));

// Something here is connected, and none of it is the signed-in person's (Access ▸ People): the way on is the owner's
// grant, not a connection. Held until `accessKnown`, as every "nothing to send with" answer is.
export const nothingShared = (): boolean => accessKnown.value && !anyProviderReady() && anyProvider(providerReady);

export const accessStateFor = (provider: AgentProvider): ProviderAccessState => ({
    ready: providerReady(provider),
    withheld: providerWithheld(provider),
    access: accessFor(provider),
    needsReauth: accountsOf(provider).some((account) => account.needsReauth === true),
});

// The chip a provider withheld from the signed-in person wears, in the words every access refusal uses.
export const withheldBadge = (provider: AgentProvider): string | undefined => (providerWithheld(provider) ? t(`common.access.short.notShared`) : undefined);

/* WHETHER THERE IS A SIGN-IN HERE AT ALL, which is a different question from whether this provider is ready. */
export const hasSignIn = (provider: AgentProvider): boolean => accessFor(provider) !== undefined;

// How a locked provider states its price in one chip. `free` leads with the word that changes a decision, a
// user who has connected nothing should be able to see, without connecting anything, that one of these rows
// costs nothing; the others name what they'd have to already pay for.
const KIND_BADGE: Record<AccessKind, (access: ProviderAccess) => string> = {
    free: (access) => t(`chat.access.freeBadge`, { requirement: requirementWords(access, `name`) }),
    subscription: (access) => t(`chat.access.needsBadge`, { requirement: requirementWords(access, `needed`) }),
};

// Chip a provider's section header shows: nothing once ready (a usable provider looks like the plain default),
// else its access requirement. A provider withheld from the person has no price to state: connecting it would not make
// it theirs, so its chip is the access answer (withheldBadge) and never this one.
export const accessBadge = (provider: AgentProvider): string | undefined => {
    const state = accessStateFor(provider);
    if (state.ready || state.withheld || state.access === undefined) {
        return undefined;
    }
    return KIND_BADGE[state.access.kind](state.access);
};

// Connect gate's pitch and the button's accessible name (`action`); the visible chip just shows the provider's
// name. Grok's requirement depends on harness: under Claude Code it needs the translator's SuperGrok subscription.
export const connectPitch = (provider: AgentProvider, harness: AgentHarness): { copy: string; action: string } | undefined => {
    const access = accessFor(provider);
    if (access === undefined) {
        return undefined;
    }
    const runs =
        providerTraits(provider)?.ownSignInLoop !== undefined && selectedLoop(offeredLoops(provider), harness) === `claude-code`
            ? t(`chat.access.runsUnderClaudeCode`, { runs: runsWords(access) })
            : runsWords(access);
    const requirement = requirementWords(access, `object`);
    return {
        copy: t(`chat.access.connectPitch`, { requirement, runs }),
        action: t(`chat.access.connectAction`, { requirement }),
    };
};

// Whether who is signed in has been read: the half of `accessKnown` no endpoint's catalog can hold up.
export const signInsKnown: ComputedRef<boolean> = computed(() => (computerAgents.value ? harnessesListed.value : accountsLoaded.value));

// Both accountsLoaded and endpointsLoaded must be true before a surface says "nothing to send with": the
// account half lands first and, alone, showed a connect wall a beat before an API key arrived to contradict it.
// On this computer the sidecar's provider listing (`harnessesListed`) is the whole picture.
export const accessKnown: ComputedRef<boolean> = computed(() => signInsKnown.value && (computerAgents.value || endpointsLoaded.value));
