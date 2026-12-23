// Model catalog discovery for the Google channel (Antigravity), reached only through the translator (CLIProxyAPI) since
// Google publishes no Anthropic endpoint; the translator's own model list is the catalog. Antigravity vends more than
// Gemini (Claude Opus/Sonnet, GPT-OSS too), so membership is decided by `owned_by`, not an id prefix. That list is the
// translator's built-in catalog, not what each account may call: a row Google refuses is learned from the refusal
// (gemini-catalog.ts `refused`), never predicted from Google's own metadata, whose ids differ from the translator's.
import { EFFORT_TIERS } from "@intentic/sandbox-contract/models/agent-catalog";
import { SMALLEST_TURN_WINDOW } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import { writesTextByName } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { z } from "zod";
import { getJson } from "../../agent/models/model-discovery.js";
import { opt } from "../../opt.js";

// A model the user can chat with, not one of the image/audio/embedding endpoints Google ships alongside it, nor the
// classifier behind Antigravity's own background safety monitor (`gemini-4-hydrogen-sonar`), which Google publishes no
// name for and keeps out of its own picker.
export const isChatModel = (id: string): boolean => writesTextByName(id) && !/sonar/i.test(id);

// Modalities are part of a model's identity, not a detail: OpenCode defaults an undeclared capability to false, which
// silently drops an image from the request rather than erroring. Discovered from the translator's own
// supportedInputModalities per model, not guessed from the id.
export interface GeminiModel {
    readonly id: string;
    readonly label: string;
    readonly inputModalities: readonly InputModality[];
    // The reasoning tiers the translator takes for this model, in the shared vocabulary (EFFORT_TIERS); read from its
    // management catalog or inferred from multiple same-family level ids when that catalog omits the scale.
    readonly efforts?: string[];
    // The tokens one request may carry, and one answer may take, as the translator publishes them (`inputTokenLimit`,
    // `outputTokenLimit`); absent where it publishes none. OpenCode has no catalog row for this channel, and a model it
    // is not told the window of runs as a 200k one, compacting at 170k: with ~90k of every request taken by the prompt and
    // tool list, a 1M-window Gemini turn compacted every few steps and re-read what each summary dropped, for hours,
    // until the account's allowance ran out (bucket-h64c, desert-5jyu, carpet-576n, 2026-11/12).
    readonly contextWindow?: number;
    readonly outputLimit?: number;
    // The row this id is one thinking level of, which takes that level as an effort (foldLevels); pickers list that one.
    readonly foldedInto?: string;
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
            // A display name that only repeats the id names nothing; the id humanizes instead.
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

// The level an id ends on and the model it is a level of (`gemini-4-neon-high` → `gemini-4-neon`, `high`); undefined
// for an id that names none (`gemini-3.8-flash-tiered`).
const levelOf = (id: string): { readonly stem: string; readonly level: string } | undefined => {
    const cut = id.lastIndexOf("-");
    const level = id.slice(cut + 1);
    return cut > 0 && EFFORT_TIERS.includes(level) ? { stem: id.slice(0, cut), level } : undefined;
};

// Google's ids for a model served on its tiered capacity (`gemini-4-hydrogen-tiered-xhigh`, `gemini-3.8-flash-tiered`),
// which it names as the level itself ("Gemini 4 Hydrogen (XHigh)"): the same model, so the qualifier is no part of the
// family. Every account the translator held (31, 2026-12-17) listed `gemini-3.8-flash-tiered` and no other 3.8 Flash id,
// so the bare `gemini-3.8-flash` resolved to it (the translator's last bare-family fallback, `tiered`) on all of them.
const TIERED = /-tiered$/;

// The model a row is one form of: its id without the level it ends on, or the tiered qualifier.
const familyOf = (id: string): string => (levelOf(id)?.stem ?? id).replace(TIERED, "");

// What a row's own label ends on that a row standing for its whole family no longer is: its level, plus "(Tiered)".
const qualifiersOf = (id: string): string[] => {
    const named = levelOf(id);
    if (named === undefined) {
        return TIERED.test(id) ? ["tiered"] : [];
    }
    return [...(TIERED.test(named.stem) ? ["tiered"] : []), named.level];
};

// Some translator catalog versions list every reasoning level as a separate id but omit `thinking.levels` from their
// management catalog. When at least two known level suffixes share a family, those ids themselves publish the supported
// scale. Prefer the bare family id for the OpenCode row; where there is none, use the strongest ordinary variant. This
// works for future family names without maintaining a list of Gemini models, and does not infer a scale from one suffix.
const inferEffortScales = (models: readonly GeminiModel[]): GeminiModel[] => {
    const families = new Map<string, GeminiModel[]>();
    for (const model of models) {
        const family = familyOf(model.id);
        const siblings = families.get(family) ?? [];
        siblings.push(model);
        families.set(family, siblings);
    }
    const inferred = new Map<string, string[]>();
    for (const [family, siblings] of families) {
        if (siblings.some((model) => model.efforts !== undefined)) {
            continue;
        }
        const levels = new Set(siblings.flatMap((model) => {
            const named = levelOf(model.id);
            return named === undefined ? [] : [named.level];
        }));
        if (levels.size < 2) {
            continue;
        }
        const efforts = EFFORT_TIERS.filter((tier) => levels.has(tier));
        const strongest = efforts.at(-1);
        const head = siblings.find((model) => model.id === family) ??
            siblings.find((model) => levelOf(model.id)?.level === strongest && !TIERED.test(model.id)) ??
            siblings.find((model) => levelOf(model.id)?.level === strongest);
        if (head !== undefined) {
            inferred.set(head.id, efforts);
        }
    }
    return models.map((model) => {
        const efforts = inferred.get(model.id);
        return efforts === undefined ? model : { ...model, efforts };
    });
};

// The translator may list each thinking level of one Google model as an id of its own (`gemini-4-neon-low` … `-xhigh`),
// plus a bare family id of its own making that picks a level itself (`gemini-4-neon`). Ordinarily one of those ids
// publishes the whole scale and takes the level as `reasoning_effort` (opencode-config.ts effortVariants); some
// management catalogs omit that scale, so infer it from multiple level ids in the family. Listed side by side, the
// picker offered every level as a model and the composer's effort meter beside it. Each level the scaled row offers,
// and the bare id, is marked as folded into it; the ids all stay in the catalog, so a chat or automation pinned to one
// still runs, and so does a level Google serves on its tiered capacity. The scaled row drops the level or "(Tiered)" its
// own label ends on ("Claude Opus 5.5 (High)"), since it now stands for the whole family. A family two scaled rows claim
// folds into neither, as does a level the scale lacks. The translator sends the level a turn picks as that level's own id
// (CLIProxyAPI selectThinkingVariant: `gemini-4-hydrogen-xhigh` at `low` goes out as `gemini-4-hydrogen-low`), and Google
// thinks to it: 91 and 110 reasoning tokens at `low`, 414 at `xhigh`, for the same question (2026-12-17).
export const foldLevels = (models: readonly GeminiModel[]): GeminiModel[] => {
    const scaledModels = inferEffortScales(models);
    const scaled = new Map<string, GeminiModel | undefined>();
    for (const model of scaledModels.filter((row) => row.efforts !== undefined)) {
        const family = familyOf(model.id);
        scaled.set(family, scaled.has(family) ? undefined : model);
    }
    const intoOf = (model: GeminiModel): string | undefined => {
        const named = levelOf(model.id);
        const into = model.efforts === undefined ? scaled.get(familyOf(model.id)) : undefined;
        return into !== undefined && (named === undefined || into.efforts?.includes(named.level) === true) ? into.id : undefined;
    };
    const folded = new Map(
        scaledModels.flatMap((model) => {
            const into = intoOf(model);
            return into === undefined ? [] : [[model.id, into] as const];
        }),
    );
    const heads = new Set(folded.values());
    return scaledModels.map((model) => {
        const into = folded.get(model.id);
        if (into !== undefined) {
            return { ...model, foldedInto: into };
        }
        const qualifiers = heads.has(model.id) ? qualifiersOf(model.id) : [];
        if (qualifiers.length === 0) {
            return model;
        }
        let label = model.label;
        for (let pass = 0; pass < qualifiers.length; pass++) {
            for (const qualifier of qualifiers) {
                label = label.replace(new RegExp(`\\s*(?:\\(${qualifier}\\)|\\b${qualifier})$`, "i"), "");
            }
        }
        if (label === model.label || label === "") {
            return model;
        }
        return { ...model, label };
    });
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
