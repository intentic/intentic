// Model catalog discovery for the Google channel (Antigravity), reached only through the translator (CLIProxyAPI) since
// Google publishes no Anthropic endpoint; the translator's own model list is the catalog. Antigravity vends more than
// Gemini (Claude Opus/Sonnet, GPT-OSS too), so membership is decided by `owned_by`, not an id prefix. That list is the
// translator's built-in catalog, not what each account may call: a row Google refuses is learned from the refusal
// (gemini-catalog.ts `refused`), never predicted from Google's own metadata, whose ids differ from the translator's.
import { EFFORT_TIERS } from "@intentic/sandbox-contract/models/agent-catalog";
import { SMALLEST_TURN_WINDOW } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { z } from "zod";
import { getJson } from "../../agent/models/model-discovery.js";
import { opt } from "../../opt.js";

// A model the user can chat with, not one of the image/audio/embedding endpoints Google ships alongside it.
export const isChatModel = (id: string): boolean => !/(image|embedding|imagen|tts|audio|veo|moderation)/i.test(id);

// Modalities are part of a model's identity, not a detail: OpenCode defaults an undeclared capability to false, which
// silently drops an image from the request rather than erroring. Discovered from the translator's own
// supportedInputModalities per model, not guessed from the id.
export interface GeminiModel {
    readonly id: string;
    readonly label: string;
    readonly inputModalities: readonly InputModality[];
    // The reasoning tiers the translator takes for this model, in the shared vocabulary (EFFORT_TIERS); absent where it
    // publishes none, which offers no effort rather than a guessed one.
    readonly efforts?: string[];
    // The tokens one request may carry, and one answer may take, as the translator publishes them (`inputTokenLimit`,
    // `outputTokenLimit`); absent where it publishes none. OpenCode has no catalog row for this channel, and a model it
    // is not told the window of runs as a 200k one, compacting at 170k: with ~90k of every request taken by the prompt and
    // tool list, a 1M-window Gemini turn compacted every few steps and re-read what each summary dropped, for hours,
    // until the account's allowance ran out (bucket-h64c, desert-5jyu, carpet-576n, 2026-11/12).
    readonly contextWindow?: number;
    readonly outputLimit?: number;
}


// Vocabulary OpenCode's model config understands; an unlisted modality is dropped rather than passed through, since an
// unknown name there is a boot-time schema failure for the whole runtime (Grok's server included, one `opencode serve`
// drives both).
export type InputModality = "text" | "image" | "audio" | "video" | "pdf";

const KNOWN_MODALITIES: readonly InputModality[] = ["text", "image", "audio", "video", "pdf"];

const isKnownModality = (modality: string): modality is InputModality => (KNOWN_MODALITIES as readonly string[]).includes(modality);

// Assumes image support when unlisted: guessing text-only fails silently, guessing image fails loudly instead.
const ASSUMED_MODALITIES: readonly InputModality[] = ["text", "image"];

// The translator's own name for the Google channel; this app's wire id for the same channel is `gemini`.
const CHANNEL = "antigravity";

// Served only when discovery and the persisted catalog are empty; strongest first, also the picker's display.
export const SEED_GEMINI_MODELS: readonly GeminiModel[] = [
    { id: "claude-opus-4-6-thinking", label: "Claude Opus 4.6 (Thinking)", inputModalities: ["text", "image"] },
    { id: "gemini-pro-agent", label: "Gemini 3.1 Pro (High)", inputModalities: ["text", "image", "audio", "video"] },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Thinking)", inputModalities: ["text", "image"] },
    { id: "gemini-3-flash-agent", label: "Gemini 3.5 Flash (High)", inputModalities: ["text", "image", "audio", "video"] },
    { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)", inputModalities: ["text"] },
];

const base = (translatorUrl: string): string => translatorUrl.replace(/\/$/, "");

// Parse HTTP JSON before catalog membership is trusted. Optional display metadata can be discarded independently.
const AdvertisedCatalog = z.object({ data: z.array(z.object({ id: z.string().min(1), owned_by: z.string().optional() })) });
const PublishedCatalog = z.object({ models: z.array(z.unknown()) });
// A token limit as Google's model list spells one; anything but a positive whole number reads as unpublished.
const TokenLimit = z.number().int().positive().optional().catch(undefined);
const PublishedModel = z.object({
    name: z.string(),
    displayName: z.string().optional().catch(undefined),
    supportedInputModalities: z.array(z.string().catch("")).optional().catch(undefined),
    inputTokenLimit: TokenLimit,
    outputTokenLimit: TokenLimit,
});

// What /v1beta/models says of one model beyond its id.
interface Published {
    readonly label?: string;
    readonly inputModalities?: readonly InputModality[];
    readonly contextWindow?: number;
    readonly outputLimit?: number;
}

// Display names, input modalities and token limits keyed by id, from /v1beta/models (which lacks the channel but has
// all three); the catalog joins this with /v1/models's channel tag. Humanizing an id alone gets the name wrong
// (`gemini-pro-agent` isn't "Gemini Pro Agent").
const publishedModels = async (translatorUrl: string, token: string, fetchImpl: typeof fetch): Promise<Map<string, Published>> => {
    const json = await getJson<unknown>(`${base(translatorUrl)}/v1beta/models`, token, fetchImpl);
    const catalog = PublishedCatalog.safeParse(json);
    const published = new Map<string, Published>();
    for (const entry of catalog.success ? catalog.data.models : []) {
        const parsed = PublishedModel.safeParse(entry);
        if (!parsed.success) {
            continue;
        }
        const model = parsed.data;
        const id = model.name.replace(/^models\//, "");
        const modalities = (model.supportedInputModalities ?? []).filter(isKnownModality);
        published.set(id, {
            // A display name that only repeats the id (`gemini-4-hydrogen-sonar`) names nothing; the id humanizes instead.
            ...(model.displayName !== undefined && model.displayName !== "" && model.displayName !== id ? { label: model.displayName } : {}),
            // An empty list means nothing usable was published, not that the model takes no input; left absent instead.
            ...(modalities.length > 0 ? { inputModalities: modalities } : {}),
            ...opt("contextWindow", model.inputTokenLimit),
            ...opt("outputLimit", model.outputTokenLimit),
        });
    }
    return published;
};

// Undefined is an unreadable or stalled advertisement, not an authoritative empty list.
const DISCOVERY_DEADLINE_MS = 8_000;

// The tiers a published thinking scale names that the shared vocabulary knows, weakest first; the translator's own
// spellings outside it (a budget, `auto`) are dropped rather than guessed at.
export const effortsOf = (levels: readonly string[] | undefined): string[] | undefined => {
    const known = EFFORT_TIERS.filter((tier) => levels?.includes(tier) === true);
    return known.length === 0 ? undefined : known;
};

// Each model's thinking scale as the translator's management catalog publishes it (CliProxyClient.models), keyed by id;
// a failed read is an empty map, which costs the picker its effort choice and nothing else.
export type GeminiEffortSource = () => Promise<ReadonlyMap<string, readonly string[]>>;

export const discoverGeminiModels = async (
    translatorUrl: string,
    translatorToken: string,
    fetchImpl: typeof fetch = fetch,
    efforts: GeminiEffortSource = async () => new Map(),
): Promise<GeminiModel[] | undefined> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DISCOVERY_DEADLINE_MS);
    const boundedFetch = Object.assign(
        (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => fetchImpl(url, { ...init, signal: controller.signal }),
        fetchImpl,
    );
    try {
        const [catalog, published, scales] = await Promise.all([
            getJson<unknown>(`${base(translatorUrl)}/v1/models`, translatorToken, boundedFetch),
            publishedModels(translatorUrl, translatorToken, boundedFetch),
            // allow(silent-catch): an unread thinking scale offers no effort; the catalog itself still stands
            efforts().catch((): ReadonlyMap<string, readonly string[]> => new Map()),
        ]);
        const parsed = AdvertisedCatalog.safeParse(catalog);
        if (!parsed.success) {
            return undefined;
        }
        return (
            parsed.data.data
                // The translator registers credential-pinned routes as `P/<model>` (e.g. `ic-{hash}/...`); exclude them.
                .filter((model) => model.owned_by === CHANNEL && !model.id.includes("/") && isChatModel(model.id))
                // A model whose published window cannot hold an agent turn (the channel's 16k tab-completion models) is
                // no chat model: picked, every turn on it would overflow before the first step.
                .filter((model) => (published.get(model.id)?.contextWindow ?? SMALLEST_TURN_WINDOW) >= SMALLEST_TURN_WINDOW)
                .map((model) => {
                    const tiers = effortsOf(scales.get(model.id));
                    const facts = published.get(model.id);
                    return {
                        id: model.id,
                        label: facts?.label ?? humanizeModelId(model.id),
                        inputModalities: facts?.inputModalities ?? ASSUMED_MODALITIES,
                        ...opt("efforts", tiers),
                        ...opt("contextWindow", facts?.contextWindow),
                        ...opt("outputLimit", facts?.outputLimit),
                    };
                })
        );
    } finally {
        clearTimeout(timeout);
    }
};
