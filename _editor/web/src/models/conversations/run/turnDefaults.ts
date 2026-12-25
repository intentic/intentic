import { parseJsonOr } from "@intentic/base/json";
import { type AgentHarness, AgentHarnessSchema, type AgentProvider, type PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { isEndpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { isApprovalRun } from "@intentic/sandbox-contract/policy/approvals-execution";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { definePreference } from "@intentic/ui/preference";
import { accessKnown, firstReadyProvider, providerRunnable } from "../../providers/access";
import { DEFAULT_EFFORT, DEFAULT_THINKING } from "../../providers/pickerRunSettings";
import { defaultModelFor, foldTargetOf, newerVersionOf, perProvider, providerModels, providerModelsState } from "../../providers/providerCatalog";
import { offeredHarness, offeredLoops } from "../../providers/offeredLoops";
import { localFace } from "../../../app/environments/local";
import { TURN_DEFAULT_KEYS } from "../../../app/turnDefaultKeys";

// What a new conversation starts on: the composer's last deliberate pick (model, provider, effort), never a fallback or
// a thin catalog read — those resolve at read time instead, so bad luck can't overwrite a real choice. Each field is a
// definePreference, syncing the pick across every window immediately, since the app runs a full copy per window, and
// each is the signed-in account's own (turnDefaultKeys.ts): another account on this browser starts on its own picks.

// Per-provider native model map, each entry empty (no pick) when absent or malformed; the one place that parses the
// persisted record. Never filled with a default: this is read before any catalog has answered, when the default is the
// compile-time floor's head (once claude-opus-5), and rememberPick writes the whole map back, so a pick on Codex stored that
// floor as the reader's own Claude choice. An empty entry resolves at read instead (rememberedModelFor).
const readModels = (raw: string | null): Record<AgentProvider, string> => {
    const stored = raw === null ? undefined : parseJsonOr(raw, undefined);
    const entries = (typeof stored === `object` && stored !== null ? stored : {}) as Record<string, unknown>;
    return perProvider((provider) => (typeof entries[provider] === `string` ? (entries[provider] as string) : ``));
};

// Which loop each provider was last picked on; a provider absent from it opens on its default loop.
export type HarnessPicks = Readonly<Partial<Record<AgentProvider, AgentHarness>>>;

// Stored as `provider=loop` pairs. The key once held one global pick that every provider then ran under; that pick was
// made on Codex's chip, so it is kept for Codex alone rather than imposed on Grok, whose Claude Code loop needs a sign-in
// of its own. A pair naming no loop this build knows is dropped, not guessed.
const readHarnesses = (raw: string | null): HarnessPicks => {
    const stored = raw === `claude-code` ? `codex=claude-code` : (raw ?? ``);
    const pairs = stored.split(`,`).map((pair) => pair.split(`=`));
    return Object.fromEntries(
        pairs.flatMap(([provider, harness]) => {
            const loop = AgentHarnessSchema.safeParse(harness);
            return provider !== undefined && provider !== `` && loop.success ? [[provider, loop.data] as const] : [];
        }),
    );
};

const writeHarnesses = (picks: HarnessPicks): string =>
    Object.entries(picks)
        .map(([provider, harness]) => `${provider}=${harness}`)
        .join(`,`);

// Turn prefs a new conversation seeds from. In a sandbox permission mode is not one of them (see startingMode, per
// conversation); on this computer, whether an agent asks is.
export const turnDefaults = {
    provider: definePreference<AgentProvider | undefined>({
        key: TURN_DEFAULT_KEYS.provider,
        // Undefined is a real value here: nobody has chosen yet, which is not the same as having chosen Claude. Every
        // surface that would otherwise name a provider reads this, so a sandbox whose owner never picked one is never
        // told that some particular vendor is missing. A native id and an endpoint id both
        // restore; an ACP agent's id names a capability this sandbox may no longer have, so it reads as unchosen.
        read: (raw) =>
            raw !== null && (NATIVE_PROVIDERS.includes(raw as NativeProvider) || isEndpointProvider(raw)) ? (raw as AgentProvider) : undefined,
        write: (provider) => provider ?? null,
    }),
    // The loop picked per provider: a Claude Code pick on Codex says nothing about Grok, whose Claude Code loop needs a
    // sign-in of its own. A provider offered one loop never reads it (rememberedHarnessFor).
    harnesses: definePreference<HarnessPicks>({
        key: TURN_DEFAULT_KEYS.harnesses,
        read: readHarnesses,
        write: writeHarnesses,
    }),
    models: definePreference<Record<AgentProvider, string>>({
        key: TURN_DEFAULT_KEYS.models,
        read: readModels,
        write: (models) => JSON.stringify(models),
    }),
    // The two fallbacks are the pickers' own opening state (pickerRunSettings.ts), imported rather than spelled
    // again: a conversation that starts on one tier while every picker opens on another is two answers to one
    // question, and nothing would have caught them drifting apart.
    effort: definePreference<string>({
        key: TURN_DEFAULT_KEYS.effort,
        read: (raw) => raw ?? DEFAULT_EFFORT,
        write: (effort) => effort,
    }),
    thinking: definePreference<boolean>({
        key: TURN_DEFAULT_KEYS.thinking,
        read: (raw) => (raw === null ? DEFAULT_THINKING : raw !== `false`),
        write: String,
    }),
    // Whether a new chat opens on Auto, with its model still to be chosen. Its own preference rather than a value in
    // `provider`, which only ever holds a provider a turn can really run on.
    auto: definePreference<boolean>({
        key: TURN_DEFAULT_KEYS.auto,
        read: (raw) => raw === `true`,
        write: String,
    }),
    // Whether a new chat with an agent on this computer itself asks before it acts (startingMode): the reader's last pick
    // between the two, made in the mode menu. Asking until they have made one.
    computerMode: definePreference<`default` | `bypassPermissions`>({
        key: TURN_DEFAULT_KEYS.computerMode,
        read: (raw) => (raw === `bypassPermissions` ? raw : `default`),
        write: (mode) => mode,
    }),
};

// A turn's model choice as one value: provider and model id travel together everywhere a pick does, since an id alone
// is meaningless (the same id can name different models on different providers). `value`, not `model`, so a picker row
// IS a pick.
export interface TurnPick {
    readonly provider: AgentProvider;
    readonly value: string;
}

// Writes provider and model together, as one pick, so the two can never disagree: previously two separate writers could
// record a chosen model under whichever provider a different tab had last switched to. Callers state a pick; they never
// poke the storage directly.
export const rememberPick = (pick: TurnPick): void => {
    // Naming a model is the end of Auto for later chats too: the owner just answered the question Auto exists to ask.
    turnDefaults.auto.value = false;
    turnDefaults.provider.value = pick.provider;
    // Per-provider, so switching away and back restores each provider's own remembered model, across a harness switch
    // too.
    turnDefaults.models.value = { ...turnDefaults.models.value, [pick.provider]: pick.value };
};

// Where a chat points when nothing has been chosen and nothing can run: a picker still has to open on some list, and
// a composer still has to name some model. Nothing SAYS this provider out loud — the surfaces that would name one read
// `turnDefaults.provider`, which is undefined here.
const UNCHOSEN: AgentProvider = `claude`;

// The user's pick when it can actually run (connected, and theirs to spend), else the first provider that can — resolved at read, never written back
// over the pick, so a provider merely slow to load once doesn't cost the choice forever. Before the connection lists
// are read (accessKnown), the pick rides through untouched: an empty list there means "haven't asked", not "nothing
// connected". The fallback is `firstReadyProvider`, the same ladder the watcher that repoints open chats falls down,
// so a chat is never born on a provider it would be moved off a beat later.
export const rememberedProviderFor = (): AgentProvider => {
    const picked = turnDefaults.provider.value;
    if (picked !== undefined && (!accessKnown.value || providerRunnable(picked))) {
        return picked;
    }
    return firstReadyProvider() ?? picked ?? UNCHOSEN;
};

// Same rule as rememberedProviderFor, for the model: the picked value when the provider's loaded catalog still offers
// it, else the provider's default, resolved at read rather than rewritten when a catalog answers thinly.
// Harness-independent, since the catalog is shared across a harness switch.
// What is remembered is the family, at its newest version (newerVersionOf): an older version is a pick for the chat it
// was made in, never the next chat's start. A remembered claude-opus-5 had every new chat open on it unasked, for a
// day and a half, after a wiped storage read back the seed floor's head; a stray click on an older row did the same.
export const rememberedModelFor = (provider: AgentProvider): string => {
    const picked = turnDefaults.models.value[provider] || defaultModelFor(provider);
    if (providerModelsState.value[provider] !== `loaded`) {
        return picked;
    }
    const catalog = providerModels.value[provider] ?? [];
    if (!catalog.some((option) => option.value === picked)) {
        return defaultModelFor(provider);
    }
    // A folded row is the row it folds into, which new chats open on; its level stays this chat's own business.
    return newerVersionOf(provider, picked)?.value ?? foldTargetOf(provider, picked)?.model ?? picked;
};

// The loop a chat on this provider opens on: its own remembered pick, while this sandbox's daemon still offers it.
export const rememberedHarnessFor = (provider: AgentProvider): AgentHarness =>
    offeredHarness(offeredLoops(provider), turnDefaults.harnesses.value[provider] ?? `native`);

// Records a loop pick for its provider alone.
export const rememberHarness = (provider: AgentProvider, harness: AgentHarness): void => {
    turnDefaults.harnesses.value = { ...turnDefaults.harnesses.value, [provider]: harness };
};

// Whether a new conversation's turns run in a worktree of their own. In a sandbox, yes. In a desktop window on a folder
// of this computer there is no such copy: an agent there works in the reader's own folder as it is (_devices/host-agents),
// so nothing it starts is isolated, and nothing about landing ever applies to it.
export const startsIsolated = (): boolean => localFace() === undefined;

// An isolated conversation (its own throwaway worktree) runs unattended; a main-tree one proposes a plan first. Not
// persisted with the turn prefs: this is a per-task posture the agent can escalate mid-turn, and remembering it would
// leak one agent's escalation onto the next agent's start. On this computer, outside every sandbox, nothing contains the
// agent, so a conversation starts by asking until the reader has once picked otherwise in the mode menu, and then as they
// picked: whether agents may act unasked on this computer is about the computer and the reader, not about one task.
//
// A run carrying out what the owner approved works in the main tree and has its yes already, so a message in it goes on
// doing it rather than asking for a second one (2026-12-25: "Go for it", sent to an approved action, came back as a plan).
export const startingMode = (isolated: boolean, conversationId?: string): PermissionMode => {
    if (localFace() !== undefined) {
        return turnDefaults.computerMode.value;
    }
    return isolated || (conversationId !== undefined && isApprovalRun(conversationId)) ? `bypassPermissions` : `plan`;
};
