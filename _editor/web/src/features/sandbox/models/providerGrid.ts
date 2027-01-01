import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { isEndpointProvider, isFreeProvider, termsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { isKeyOnlyProvider, KEY_ONLY_PROVIDERS, KEY_PROVIDERS, keyBeside, type KeyOnlyProvider, type KeyProvider } from "@intentic/sandbox-contract/models/key-providers";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { ProviderKey, ProviderKeySource } from "@intentic/sandbox-contract/state/arrival";
import { t } from "@intentic/ui/i18n";
import type { ModelSourceStanding } from "./modelSources";

// SANDBOX ▸ MODELS IS A GRID: one tile per way this sandbox can run a model, each pressed open onto one panel that holds
// everything about it (its accounts, the one button that adds one, the sign-in while it runs). Pure: the view reads the
// stores and hands facts in, so the order, the words on a tile and which tile opens on arrival are testable without a
// sandbox.
//
// It replaced a list of what was connected stacked over three "ways in" lanes, which offered two doors to the same act
// (a connected provider's "Add another account", and its tile again in a lane below) and led with the free sign-in as
// if it were the recommended one. Here every provider is a peer, and free is a label, not a position.

/** The tile for models this sandbox runs itself, beside the providers' own. */
export const LOCAL_TILE = `local`;
type VendorTile = NativeProvider | KeyOnlyProvider;
export type TileKey = VendorTile | typeof LOCAL_TILE;

/**
 * The grid, in the spec table's order (the product's own order of providers) and this machine last. Fixed: connecting
 * one never moves a tile, so a reader who learnt where Claude is finds it there next time.
 */
export const MODEL_TILES: readonly TileKey[] = [...NATIVE_PROVIDERS, ...KEY_ONLY_PROVIDERS, LOCAL_TILE];

/** The grid a reader is drawn: Local models only for one who may add to them, since every press under that tile writes a connection. */
export const shownTiles = (localOpen: boolean): readonly TileKey[] => MODEL_TILES.filter((tile) => tile !== LOCAL_TILE || localOpen);

export const isProviderTile = (key: string): key is NativeProvider => NATIVE_PROVIDERS.some((provider) => provider === key);

export const isVendorTile = (key: string): key is VendorTile => isProviderTile(key) || isKeyOnlyProvider(key);

// The card a key belongs to (providerCatalog.ts keyPanelFor), handed in so this module reads no store.
export type BesideOf = (provider: AgentProvider) => VendorTile | undefined;
const besideNone: BesideOf = () => undefined;

/**
 * Which tile a provider lives under: its own; a vendor's API key under the sign-in it is the alternative to, as one more
 * row of that card (the owner, 2026-11-05: "under that provider, like an account"); Local models for any other model
 * this sandbox serves or is pointed at.
 */
export const tileOf = (provider: AgentProvider, besideOf: BesideOf = besideNone): TileKey | undefined =>
    isVendorTile(provider) ? provider : (besideOf(provider) ?? (isEndpointProvider(provider) ? LOCAL_TILE : undefined));

/**
 * How many tiles stand in a row where `fit` of them could: as many rows as that takes, filled evenly. Twelve tiles in room
 * for ten are two rows of six, never ten and a leftover two (the owner, 2026-12-29), and a thirteenth makes seven and six.
 */
export const tilesPerRow = (count: number, fit: number): number => (count === 0 ? 1 : Math.ceil(count / Math.ceil(count / fit)));

/** What a tile takes to connect: nothing, a plan the reader pays for, or a key billed by use. */
export type TileTerms = `free` | `plan` | `key`;
export const tileTerms = (key: TileKey): TileTerms => (key === LOCAL_TILE || isFreeProvider(key) ? `free` : isKeyOnlyProvider(key) ? `key` : `plan`);

export interface TileFacts {
    // Accounts held (a provider), or models served and servers pointed at (Local models).
    readonly count: number;
    // The worst any of them is in (modelSources.ts), when there is any.
    readonly standing: ModelSourceStanding | undefined;
    // Its sign-in is the one in flight, or the one that just ended without connecting anything.
    readonly signingIn: boolean;
    readonly failed: boolean;
    // The desktop app found it signed in on this computer (lib/foundOnComputer.ts).
    readonly found: boolean;
}

export type TileTone = `live` | `danger`;

/**
 * What is happening with a tile, which takes its one line under the name while it lasts. Otherwise that line says how many
 * accounts the tile holds (tileCount), and on one that holds none what it takes to connect (tileTerms). A sign-in found on
 * this computer is a corner badge.
 */
export const tileLine = (facts: TileFacts): { readonly text: string; readonly tone: TileTone } | undefined => {
    if (facts.signingIn) {
        return { text: t(`connect.providerTile.signingIn`), tone: `live` };
    }
    if (facts.failed) {
        return { text: t(`connect.providerGrid.didntConnect`), tone: `danger` };
    }
    return undefined;
};

/** How many accounts or models the tile holds, when there is any; drawn as a number beside its standing's mark. */
export const tileCount = (facts: TileFacts): number | undefined => (facts.count > 0 ? facts.count : undefined);

/**
 * The tile open on arrival. The provider a link named, the sign-in in flight or the one that just failed (it is the
 * reader's turn), else whatever needs a person; then a provider the desktop app just found signed in on this computer
 * (its panel's Connect is the one click that address was opened for); failing those, the first provider already
 * connected, else the grid's first tile. Some tile is always open, as every master/detail view here arrives with one
 * selected (roles does the same): a grid with an empty detail pane reads as a page that has not finished loading.
 */
export const arrivalTile = (
    facts: {
        readonly asked?: AgentProvider;
        readonly live?: AgentProvider;
        readonly failed?: AgentProvider;
        readonly needing?: AgentProvider;
        readonly found?: AgentProvider;
        readonly connected?: AgentProvider;
    },
    besideOf: BesideOf = besideNone,
): TileKey =>
    [facts.asked, facts.live, facts.failed, facts.needing, facts.found, facts.connected]
        .map((provider) => (provider === undefined ? undefined : tileOf(provider, besideOf)))
        .find((key) => key !== undefined) ?? MODEL_TILES[0]!;

/** Whether the vendor's terms forbid the one way its sign-in is used here. */
export const forbidsSignIn = (provider: AgentProvider): boolean => termsOf(provider, `native`)?.status === `against-terms`;

/**
 * The vendor's key that costs nothing, where its terms forbid the sign-in beside it: the panel leads with the key and the
 * sign-in follows with its warning. The lit press was the forbidden one, and nothing said the key under it was free.
 */
export const freeKeyBeside = (provider: AgentProvider): KeyProvider | undefined => {
    const key = forbidsSignIn(provider) ? keyBeside(provider) : undefined;
    return key?.freeTier === true ? key : undefined;
};

/**
 * What a link naming a provider (`?provider=`: the chat's Try again, a picker row, a job whose model is missing) does:
 * opens its tile, and starts its sign-in only while nothing of it is connected. One already connected, an account needing
 * a reconnect included, waits for the reader's press: a sign-in the page started by itself over a provider that is
 * already connected read as the page contradicting itself. A link naming a key opens the card it is a row of and starts
 * nothing: there is no sign-in to a key. Nor does one the vendor forbids start by itself: the panel says so first.
 * Undefined for a provider no tile holds.
 */
export const linkArrival = (
    provider: AgentProvider,
    ready: (provider: AgentProvider) => boolean,
    besideOf: BesideOf = besideNone,
): { readonly tile: TileKey; readonly signIn: boolean } | undefined => {
    const tile = tileOf(provider, besideOf);
    return tile === undefined ? undefined : { tile, signIn: isProviderTile(provider) && !ready(provider) && !forbidsSignIn(provider) };
};

// What the row of what just connected says (ConnectLanded.vue): what it is, who signed in, whether it replaced an account
// already here, and the provider's site whose tab the reader may now close.
export interface LandedCard {
    readonly label: string;
    readonly who?: string | undefined;
    readonly refreshed?: boolean | undefined;
    readonly tab?: string | undefined;
    // A local model that finished loading: ready, not connected.
    readonly ready?: boolean | undefined;
}

/**
 * The providers the desktop app found signed in on this computer (`?found=`) that this sandbox does not hold yet, in grid
 * order: each tile's corner badge, and the tile open on arrival. One that becomes ready leaves the list.
 */
export const foundSignIns = (found: readonly AgentProvider[], ready: (provider: AgentProvider) => boolean): readonly NativeProvider[] =>
    NATIVE_PROVIDERS.filter((provider) => found.includes(provider) && !ready(provider));

// The API keys from the owner's devices that a look found: only ones this sandbox can reach, and not ones an endpoint
// already held when the view opened. A key added during this visit still counts, so the count beside Find API keys does
// not drop under the press that added it; its panel row gives way to the key's own connection row (keysFoundFor).
export const offeredKeys = (keys: readonly ProviderKey[], addedHere: ReadonlySet<string>): readonly ProviderKey[] =>
    keys.filter((key) => key.applicable && (!key.added || addedHere.has(key.id)));

/**
 * A found key belongs on its vendor's card, just like a pasted key. Gateways stay under Local models.
 */
export const keyTile = (key: Pick<ProviderKey, `provider`>): TileKey => {
    const beside = KEY_PROVIDERS.find((entry) => entry.id === key.provider)?.beside;
    return beside !== undefined && isVendorTile(beside) ? beside : LOCAL_TILE;
};

/** The found keys a tile's panel offers and its corner marks: its own, less any this sandbox holds by now. */
export const keysFoundFor = (keys: readonly ProviderKey[], tile: TileKey): readonly ProviderKey[] =>
    keys.filter((key) => !key.added && keyTile(key) === tile);

// The files a look for API keys reads on each connected computer, as the grid's (i) names them: the daemon's KEY_FILES
// and OpenClaw's per-agent profiles (migrations/provider-keys.ts), paths the same in every language.
export const KEY_FILES_READ = [
    `~/.codex/auth.json`,
    `~/.gemini/.env`,
    `~/.hermes/.env`,
    `~/.hermes/auth.json`,
    `~/.local/share/opencode/auth.json`,
    `~/.openclaw/agents/*/agent/auth-profiles.json`,
] as const;

// The tool a found API key was read from, by its own name: product names, the same in every language.
export const KEY_SOURCE_LABELS = {
    hermes: `Hermes`,
    openclaw: `OpenClaw`,
    opencode: `opencode`,
    gemini: `Gemini CLI`,
    codex: `Codex`,
} as const satisfies Record<ProviderKeySource, string>;
