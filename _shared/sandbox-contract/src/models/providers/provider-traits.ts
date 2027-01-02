// WHAT EACH NATIVE PROVIDER IS, beyond what its spec row (provider-specs.ts) says it costs and how it signs in: one row per
// provider of every fact a surface used to answer with `provider === "x"`. A reader asks the trait ("is Anthropic itself on
// the wire", "does its key travel through the hub"), never the name, so a new provider is one row the compiler makes
// complete (`satisfies Record<NativeProvider, …>`) instead of a branch hunt across the editor and the daemon.
// Pure data with no schema, so the contract lock does not see it.
import type { AgentLoop } from "../../schemas/agent.js";
import type { NativeProvider } from "../provider-specs.js";

// Who a model provider's own hosts belong to, for the compliance report's data-flow list. A region is given only where the
// operator publishes one.
export interface ProviderDestination {
    readonly hosts: readonly string[];
    readonly operator: string;
    readonly region?: string;
    readonly thirdCountry: boolean;
}

export interface ProviderTraits {
    // Its account is a key that does not rotate, so it may travel through the connections hub (schemas/connection-hub.ts).
    readonly hubAccount: boolean;
    // Its own hosts and their operator, for the compliance report; absent where the report names none.
    readonly destination?: ProviderDestination;
    // Anthropic itself serves the wire, not a vendor wearing Anthropic's API: its prompt cache lifetime is published, the
    // CLI's tool search and fast mode reach it, and a cold-cache trim is worth making.
    readonly firstPartyAnthropic: boolean;
    // Its models' weights are published (GLM, Kimi): a hosted open-weight model, which runs on the standard harness
    // profile rather than the full one (models/harness/harness-profile.ts).
    readonly openWeight: boolean;
    // The reasoning ladder its models climb before a catalog says otherwise. `anthropic` claims `max` in the floor.
    // `published` has no floor: a model takes a level only where its
    // catalog row lists one, and a level picked for any other reaches no request.
    readonly effortScale: "anthropic" | "standard" | "published";
    // It publishes an extended-thinking switch a person may turn off, on the models that take one (Model.alwaysThinks).
    readonly thinkingToggle: boolean;
    // An account its organisation switched off stays marked until a turn answers on it or a person presses to measure it
    // again, so words waiting for it have an end somebody can bring.
    readonly seatMark: boolean;
    // Which account an unnamed pick lands on depends on the model, so an unnamed model is judged as the catalog's default.
    readonly placesByModel: boolean;
    // Every model an account runs spends one allowance, and the provider publishes no reading that says so: a spent
    // allowance refused on one model is spent on all of them, so its refusal is filed under no model. Filed under the
    // model, Devin's "weekly usage quota has been exhausted" held only that model, and the account read open for its
    // other one and took the next turn to be refused again (2026-12-16).
    readonly oneAllowance: boolean;
    // How the budget planner sees its ready accounts: each one a child may be placed on, or one pool the gateway spends.
    readonly childPlacement: "per-account" | "pooled";
    // A loop of a translator provider that spends the provider's own default sign-in (held at its own door) rather than the
    // translator's subscription: OpenCode holds Grok's xAI account. That loop holds one such account.
    readonly ownSignInLoop?: AgentLoop;
    // How the translator's sign-in for it runs, for a translator provider: a device code, a redirect the vendor's page
    // ends on, or a device login that may instead end on a loopback redirect a paired computer catches.
    readonly translatorSignIn?: "device" | "redirect" | "device-or-loopback";
    // Its sign-in must also discover a billing project, and a credential filed without one cannot run a turn.
    readonly needsProject: boolean;
    // Its vendor refuses requests that announce Claude Code, so the gateway scrubs those phrases on the way out.
    readonly refusesClaudeCodeMentions: boolean;
    // The wire its translator route speaks to OpenCode: Codex's own Responses surface, or Chat Completions.
    readonly opencodeWire: "openai-responses" | "openai-chat";
    // What the person brings back from a paste-back sign-in, named as the vendor's page names it.
    readonly pasteBack: "code" | "token";
    // Its device sign-in opens with the code already filled in, so there is nothing to type.
    readonly signInCodePrefilled: boolean;
    // Its account door keeps how each sign-in ended (the daemon's AccountDoor.status), so a card waiting on one asks that
    // and says why it failed. Watched through the account list alone, a sign-in the vendor turned away (a Meta account with
    // no plan) read as still waiting until it expired. Off for Grok, whose default door keeps none.
    readonly tellsSignIn: boolean;
    // The loop on which its models make pictures with a tool of their own, on the provider's own route only: Codex's
    // built-in image generation, through the ChatGPT plan's translator or an OpenAI key. Another provider's model on that
    // loop rides a hosted route, which refuses the tool (codex-config.ts `hostedProvider`), and the provider's models on
    // another loop have no such tool. Absent: none of its models draws. What the sandbox's `images` tool runs a picture
    // on, and what the subagent listing marks (`draws images`); a vendor's image model joins as a row here.
    readonly draws?: AgentLoop;
}

const plain = {
    hubAccount: false,
    firstPartyAnthropic: false,
    openWeight: false,
    effortScale: "standard",
    thinkingToggle: false,
    seatMark: false,
    placesByModel: false,
    oneAllowance: false,
    childPlacement: "pooled",
    needsProject: false,
    refusesClaudeCodeMentions: false,
    opencodeWire: "openai-chat",
    pasteBack: "code",
    signInCodePrefilled: false,
    tellsSignIn: false,
} as const;

// In PROVIDER_SPECS' order but for Z.ai before Meta: a derived list keeps the table's order, and HUB_ACCOUNT_PROVIDERS'
// wire enum has always listed zai first (the contract lock would see the swap).
export const PROVIDER_TRAITS = {
    claude: {
        ...plain,
        destination: { hosts: ["api.anthropic.com"], operator: "Anthropic PBC", region: "US", thirdCountry: true },
        firstPartyAnthropic: true,
        effortScale: "anthropic",
        thinkingToggle: true,
        seatMark: true,
        placesByModel: true,
        childPlacement: "per-account",
        tellsSignIn: true,
    },
    codex: {
        ...plain,
        destination: { hosts: ["chatgpt.com", "api.openai.com"], operator: "OpenAI", region: "US", thirdCountry: true },
        translatorSignIn: "device-or-loopback",
        opencodeWire: "openai-responses",
        draws: "codex",
    },
    grok: {
        ...plain,
        destination: { hosts: ["api.x.ai"], operator: "xAI", region: "US", thirdCountry: true },
        ownSignInLoop: "opencode",
        translatorSignIn: "device",
        signInCodePrefilled: true,
    },
    // Kimi models publish their own scales (`low`/`high`/`max` or `low`/`high`) and never take `medium` or `xhigh`; the
    // standard 4-rung floor showed Low/Medium/High/X-High before the catalog answered or on a row omitting `efforts`.
    kimi: {
        ...plain,
        destination: { hosts: ["api.kimi.com"], operator: "Moonshot AI", region: "CN", thirdCountry: true },
        openWeight: true,
        effortScale: "published",
        translatorSignIn: "device",
    },
    // A level goes out only as one of the variants the OpenCode config declares from a model's published scale
    // (opencode-config.ts effortVariants), so a model publishing none takes none.
    gemini: { ...plain, translatorSignIn: "redirect", needsProject: true, refusesClaudeCodeMentions: true, effortScale: "published" },
    cursor: { ...plain, hubAccount: true, placesByModel: true, tellsSignIn: true },
    devin: { ...plain, hubAccount: true, oneAllowance: true, pasteBack: "token", tellsSignIn: true },
    zai: { ...plain, hubAccount: true, openWeight: true, tellsSignIn: true, destination: { hosts: ["api.z.ai"], operator: "Z.ai", thirdCountry: true } },
    meta: { ...plain, hubAccount: true, tellsSignIn: true, destination: { hosts: ["api.meta.ai"], operator: "Meta Platforms", region: "US", thirdCountry: true } },
} as const satisfies Record<NativeProvider, ProviderTraits>;

type Table = typeof PROVIDER_TRAITS;

// The providers whose row matches `P`, as a type: `ProvidersWhere<{ hubAccount: true }>` is "cursor" | "devin" | ….
export type ProvidersWhere<P> = { [K in keyof Table]: Table[K] extends P ? K : never }[keyof Table];

// The table's own keys, which `satisfies` holds to exactly the native providers.
// SAFETY: Object.keys of a table that satisfies Record<NativeProvider, …> lists native providers and nothing else.
const PROVIDERS = Object.keys(PROVIDER_TRAITS) as NativeProvider[];

// The providers whose row passes `test`, in the table's order.
export const providersWhere = (test: (traits: ProviderTraits) => boolean): readonly NativeProvider[] =>
    PROVIDERS.filter((provider) => test(PROVIDER_TRAITS[provider]));

// One provider's row, or undefined for anything else (an endpoint, an ACP agent, a provider a newer build knows).
export const providerTraits = (provider: string): ProviderTraits | undefined => {
    const found = PROVIDERS.find((candidate) => candidate === provider);
    return found === undefined ? undefined : PROVIDER_TRAITS[found];
};

// Whether a provider's row has this trait on; false for a string no native provider answers to.
export const providerHas = (provider: string, trait: BooleanTrait): boolean => providerTraits(provider)?.[trait] === true;

type BooleanTrait = { [K in keyof ProviderTraits]-?: ProviderTraits[K] extends boolean ? K : never }[keyof ProviderTraits];

// The providers whose row matches `P`, as a list typed by them. `P` and `test` must say the same thing.
const providersTyped = <P>(test: (traits: ProviderTraits) => boolean): readonly ProvidersWhere<P>[] =>
    // SAFETY: the caller's `test` selects the rows `P` describes.
    providersWhere(test) as readonly ProvidersWhere<P>[];

// The loop a provider's models draw on, or undefined where none draws (any string no native provider answers to).
export const drawingLoop = (provider: string): AgentLoop | undefined => providerTraits(provider)?.draws;

// The providers whose models draw on some loop of theirs, in the table's order: what a picture falls back to.
export const DRAWING_PROVIDERS = providersWhere((traits) => traits.draws !== undefined);

// The providers whose static key may travel through the connections hub, typed by them.
export type HubProvider = ProvidersWhere<{ readonly hubAccount: true }>;
export const HUB_PROVIDERS = providersTyped<{ readonly hubAccount: true }>((traits) => traits.hubAccount);

// The providers whose unnamed account pick is judged for the model, typed by them.
export type ModelPlacedProvider = ProvidersWhere<{ readonly placesByModel: true }>;
export const isModelPlaced = (provider: string): provider is ModelPlacedProvider => providerHas(provider, "placesByModel");
