import type { AgentProvider } from "../schemas/agent.js";
import type { EndpointProtocol } from "../schemas/capabilities.js";

// The model APIs this sandbox knows how to reach with nothing but a key, read by the daemon (an API key found on the
// owner's computer, migrations/provider-keys.ts) and by the editor (one pasted by hand beside a provider's sign-in). A key
// becomes a model `endpoint`; each base is the vendor's own documented one, and each serves `GET <base>/models` in the
// shape the endpoint catalog reads, which is what makes a key a provider in the picker.
export interface KeyProvider {
    readonly id: string;
    readonly label: string;
    // Other names the source tools file the same provider under (opencode's models.dev ids, OpenClaw's profiles).
    readonly aliases: readonly string[];
    // The environment names a `.env` holds its key under.
    readonly env: readonly string[];
    readonly baseUrl: string;
    // Other addresses the vendor documents for the same API and the same key.
    readonly alsoAt?: readonly string[];
    readonly protocol: EndpointProtocol;
    // The Models card that holds the key. A vendor with a plan shares its sign-in's card. A key-only vendor can
    // have a card of its own without adding a sign-in or a runnable provider before the key exists.
    readonly beside?: AgentProvider;
    // Where the vendor hands out keys, and where it says what they cost: both said before a key is asked for.
    readonly keysUrl?: string;
    readonly pricingUrl?: string;
    // A new key works at no cost, up to a daily limit, until its owner sets up billing with the vendor: said in place of
    // what a key costs. The vendor may use and read what a free key sends.
    readonly freeTier?: true;
    // The model a chat on this key opens on, where the head of the vendor's own list is the wrong one to open on. Left out,
    // the head is it.
    readonly startsOn?: string;
}

// DeepSeek serves Chat Completions, Responses and Messages on one key. Keep the existing /v1 address for imported
// keys. api-docs.deepseek.com also documents the bare root for OpenAI clients.
export const DEEPSEEK_ROOT = "https://api.deepseek.com";
// Mistral serves Chat Completions and, since 2026-11-13, Responses. The regional hosts take the same keys and keep inference
// in their region (docs.mistral.ai/inference/regional-inference).
const MISTRAL_ROOT = "https://api.mistral.ai";
const MISTRAL_REGIONAL_ROOTS = ["https://api.eu.mistral.ai", "https://api.us.mistral.ai"] as const;
export const KEY_ONLY_PROVIDERS = ["deepseek", "mistral"] as const;
export type KeyOnlyProvider = (typeof KEY_ONLY_PROVIDERS)[number];
export const isKeyOnlyProvider = (id: string): id is KeyOnlyProvider => KEY_ONLY_PROVIDERS.some((key) => key === id);

export const KEY_PROVIDERS: readonly KeyProvider[] = [
    {
        id: "anthropic",
        label: "Anthropic",
        aliases: [],
        env: ["ANTHROPIC_API_KEY"],
        baseUrl: "https://api.anthropic.com",
        protocol: "anthropic",
        beside: "claude",
        keysUrl: "https://console.anthropic.com/settings/keys",
        pricingUrl: "https://www.anthropic.com/pricing#api",
    },
    {
        id: "openai",
        label: "OpenAI",
        aliases: [],
        env: ["OPENAI_API_KEY"],
        baseUrl: "https://api.openai.com/v1",
        protocol: "openai",
        beside: "codex",
        keysUrl: "https://platform.openai.com/api-keys",
        pricingUrl: "https://openai.com/api/pricing/",
    },
    { id: "openrouter", label: "OpenRouter", aliases: [], env: ["OPENROUTER_API_KEY"], baseUrl: "https://openrouter.ai/api/v1", protocol: "openai" },
    {
        id: "gemini",
        label: "Gemini",
        aliases: ["google", "google-gemini"],
        env: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        protocol: "openai",
        beside: "gemini",
        keysUrl: "https://aistudio.google.com/apikey",
        pricingUrl: "https://ai.google.dev/gemini-api/docs/pricing",
        freeTier: true,
        // Google lists its agents (antigravity-preview, deep-research) beside its models, which no chat runs on and which
        // sort first. A new key is on the free tier until its owner sets up billing: it is refused on Carbon and Neon, and
        // gets 20 requests a day of Helium, about four agent turns, against 500 of Flash Lite (AI Studio, 2026-12-24).
        startsOn: "gemini-3.5-flash-lite",
    },
    {
        id: "xai",
        label: "xAI",
        aliases: ["grok", "x-ai"],
        env: ["XAI_API_KEY", "GROK_API_KEY"],
        baseUrl: "https://api.x.ai/v1",
        protocol: "openai",
        beside: "grok",
        keysUrl: "https://console.x.ai",
        pricingUrl: "https://docs.x.ai/docs/models",
    },
    {
        id: "deepseek",
        label: "DeepSeek",
        aliases: [],
        env: ["DEEPSEEK_API_KEY"],
        baseUrl: `${DEEPSEEK_ROOT}/v1`,
        alsoAt: [DEEPSEEK_ROOT],
        protocol: "openai",
        beside: "deepseek",
        keysUrl: "https://platform.deepseek.com/api_keys",
        pricingUrl: "https://api-docs.deepseek.com/quick_start/pricing",
        startsOn: "deepseek-flash",
    },
    { id: "groq", label: "Groq", aliases: [], env: ["GROQ_API_KEY"], baseUrl: "https://api.groq.com/openai/v1", protocol: "openai" },
    {
        id: "mistral",
        label: "Mistral",
        aliases: [],
        env: ["MISTRAL_API_KEY"],
        baseUrl: `${MISTRAL_ROOT}/v1`,
        alsoAt: [MISTRAL_ROOT, ...MISTRAL_REGIONAL_ROOTS.flatMap((root) => [root, `${root}/v1`])],
        protocol: "openai",
        beside: "mistral",
        keysUrl: "https://console.mistral.ai/api-keys",
        pricingUrl: "https://mistral.ai/pricing/",
        startsOn: "mistral-large-4-0",
    },
    {
        id: "moonshot",
        label: "Moonshot",
        aliases: ["moonshotai"],
        env: ["MOONSHOT_API_KEY"],
        baseUrl: "https://api.moonshot.ai/v1",
        protocol: "openai",
        beside: "kimi",
        keysUrl: "https://platform.moonshot.ai/console/api-keys",
        pricingUrl: "https://platform.moonshot.ai/docs/pricing/chat",
    },
];

// The key a provider's card offers, if any.
export const keyBeside = (provider: AgentProvider): KeyProvider | undefined => KEY_PROVIDERS.find((entry) => entry.beside === provider);

// Its address without the slash a hand-typed one may end in, so the same API reads as the same API.
const sameBase = (one: string, other: string): boolean => one.trim().replace(/\/+$/, ``).toLowerCase() === other.trim().replace(/\/+$/, ``).toLowerCase();

// The vendor an endpoint is the API of, read off its address: what a key becomes is an endpoint at one of the vendor's own,
// whether pasted beside a sign-in or copied from the owner's computer. Any other address (a gateway, a server of the
// owner's) is no vendor's here, even one that serves the same models.
export const keyProviderFor = (baseUrl: string): KeyProvider | undefined =>
    KEY_PROVIDERS.find((entry) => [entry.baseUrl, ...(entry.alsoAt ?? [])].some((base) => sameBase(base, baseUrl)));

// Whether a key's endpoint still carries the name it was given when it arrived: the vendor's id, numbered past one already
// taken ("anthropic", "anthropic-2"), as both a pasted key (ApiKeyForm.vue) and a found one (migrations/provider-keys.ts)
// are named. Such a key is drawn as the vendor's API key; one the owner renamed is drawn by the name they chose.
export const keyNamedByDefault = (id: string, vendor: string): boolean => {
    if (id === vendor) {
        return true;
    }
    const suffix = id.startsWith(`${vendor}-`) ? id.slice(vendor.length + 1) : ``;
    return /^\d+$/.test(suffix);
};
