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
const isChatModel = (id: string): boolean => writesTextByName(id) && !/sonar/i.test(id);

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
            ...opt("label", model.displayName === "" || model.displayName === id ? undefined : model.displayName),
            // An empty list means nothing usable was published, not that the model takes no input; left absent instead.
            ...opt("inputModalities", modalities.length > 0 ? modalities : undefined),
            ...opt("contextWindow", model.inputTokenLimit),
            ...opt("outputLimit", model.outputTokenLimit),
        });
    }
    return published;
};

// The tiers a published thinking scale names that the shared vocabulary knows, weakest first; the translator's own
// spellings outside it (a budget, `auto`) are dropped rather than guessed at.
const effortsOf = (levels: readonly string[] | undefined): string[] | undefined => {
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

// The canonical key for an effort scale, independent of tier order or duplicates.
const scaleKey = (efforts: readonly string[]): string => [...new Set(efforts)].toSorted().join(",");

const isScaled = (model: GeminiModel): boolean => model.efforts !== undefined && model.efforts.length >= 2;

const isSelfEffort = (model: GeminiModel, level: string): boolean => model.efforts?.length === 1 && model.efforts[0] === level;

const sameScale = (one: readonly string[] | undefined, other: readonly string[] | undefined): boolean =>
    one !== undefined && other !== undefined && scaleKey(one) === scaleKey(other);

// Prefer the bare family id, else the strongest non-tiered level row, else any non-tiered row, else the first candidate.
const pickHead = (family: string, candidates: readonly GeminiModel[], efforts: readonly string[]): GeminiModel | undefined => {
    const strongest = EFFORT_TIERS.findLast((tier) => efforts.includes(tier));
    const matchingStrongest = candidates.filter((model) => levelOf(model.id)?.level === strongest);
    return (
        candidates.find((model) => model.id === family) ??
        matchingStrongest.find((model) => !TIERED.test(levelOf(model.id)?.stem ?? "")) ??
        matchingStrongest[0] ??
        candidates.find((model) => !TIERED.test(model.id)) ??
        candidates[0]
    );
};

// Some translator catalog versions list every reasoning level as a separate id but omit `thinking.levels` from their
// management catalog. When at least two known level suffixes share a family, those ids themselves publish the supported
// scale. Prefer the bare family id for the OpenCode row; where there is none, use the strongest ordinary variant. This
// works for future family names without maintaining a list of Gemini models, and does not infer a scale from one suffix.
const inferEffortScales = (models: readonly GeminiModel[]): GeminiModel[] => {
    const inferred = new Map<string, string[]>();
    for (const [family, siblings] of Map.groupBy(models, (model) => familyOf(model.id))) {
        const levels = new Set(siblings.map((model) => levelOf(model.id)?.level));
        const efforts = EFFORT_TIERS.filter((tier) => levels.has(tier));
        if (efforts.length < 2 || siblings.some((model) => model.efforts !== undefined)) {
            continue;
        }
        const head = pickHead(family, siblings, efforts);
        if (head !== undefined) {
            inferred.set(head.id, efforts);
        }
    }
    return models.map((model) => ({ ...model, ...opt("efforts", inferred.get(model.id) ?? model.efforts) }));
};

// The translator may list each thinking level of one Google model as an id of its own (`gemini-4-neon-low` … `-xhigh`),
// plus a bare family id (`gemini-4-neon`) and tiered ids (`gemini-4-hydrogen-tiered-high`). Newer catalogs publish
// `thinking.levels` on every row: single-level variants carry only their own suffix (e.g. `["high"]`), while both the
// bare family row and the full-scale variant may carry the same multi-level scale; older catalogs omit the scale on
// siblings or on the whole family, so `inferEffortScales` fills the latter. Listed side by side, the picker offered
// every level as a model and the composer's effort meter beside it. Pick one head per family when every multi-level
// row agrees on the scale, and fold the bare/tiered duplicates, level rows without a scale, and single-level rows whose
// scale only repeats their suffix into it; keep every id in the catalog so pinned chats and automations still run. The
// head drops the level or "(Tiered)" its own label ends on ("Claude Opus 5.5 (High)"), since it now stands for the
// whole family. A family whose multi-level rows disagree on their scale folds into neither, nor does a level the scale
// lacks. The translator sends the level a turn picks as that level's own id (CLIProxyAPI selectThinkingVariant:
// `gemini-4-hydrogen-xhigh` at `low` goes out as `gemini-4-hydrogen-low`), and Google thinks to it: 91 and 110 reasoning
// tokens at `low`, 414 at `xhigh`, for the same question (2026-12-17).
export const foldLevels = (models: readonly GeminiModel[]): GeminiModel[] => {
    const scaledModels = inferEffortScales(models);
    const scaled = new Map<string, GeminiModel>();
    for (const [family, siblings] of Map.groupBy(scaledModels, (model) => familyOf(model.id))) {
        const candidates = siblings.filter(isScaled);
        if (candidates.length === 0 || new Set(candidates.map((row) => scaleKey(row.efforts!))).size !== 1) {
            continue;
        }
        const head = pickHead(family, candidates, candidates[0]!.efforts!);
        if (head !== undefined) {
            scaled.set(family, head);
        }
    }
    const intoOf = (model: GeminiModel): string | undefined => {
        const head = scaled.get(familyOf(model.id));
        if (head === undefined || head.id === model.id) {
            return undefined;
        }
        const named = levelOf(model.id);
        if (named === undefined) {
            return model.efforts === undefined || sameScale(model.efforts, head.efforts) ? head.id : undefined;
        }
        if (head.efforts?.includes(named.level) !== true) {
            return undefined;
        }
        return model.efforts === undefined || isSelfEffort(model, named.level) || sameScale(model.efforts, head.efforts) ? head.id : undefined;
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
        const label = model.label.replace(new RegExp(`(?:\\s*(?:\\((?:${qualifiers.join("|")})\\)|\\b(?:${qualifiers.join("|")})))+$`, "i"), "");
        return label === "" ? model : { ...model, label };
    });
};

// Each model's thinking scale as the translator's management catalog publishes it (CliProxyClient.models), keyed by id;
// a failed read is an empty map, which costs the picker its effort choice and nothing else.
export type GeminiEffortSource = () => Promise<ReadonlyMap<string, readonly string[]>>;

// Undefined is an unreadable or stalled advertisement, not an authoritative empty list.
export const discoverGeminiModels = async (
    translatorUrl: string,
    translatorToken: string,
    fetchImpl: typeof fetch,
    efforts: GeminiEffortSource,
): Promise<GeminiModel[] | undefined> => {
    const [catalog, published, scales] = await Promise.all([
        getJson<unknown>(`${base(translatorUrl)}/v1/models`, translatorToken, fetchImpl),
        publishedModels(translatorUrl, translatorToken, fetchImpl),
        // an unread thinking scale offers no effort; the catalog itself still stands
        efforts().catch((): ReadonlyMap<string, readonly string[]> => new Map()),
    ]);
    return (
        AdvertisedCatalog.safeParse(catalog)
            // The translator registers credential-pinned routes as `P/<model>` (e.g. `ic-{hash}/...`); exclude them.
            .data?.data.filter((model) => model.owned_by === CHANNEL && !model.id.includes("/") && isChatModel(model.id))
            // A model whose published window cannot hold an agent turn (the channel's 16k tab-completion models) is
            // no chat model: picked, every turn on it would overflow before the first step.
            .filter((model) => (published.get(model.id)?.contextWindow ?? SMALLEST_TURN_WINDOW) >= SMALLEST_TURN_WINDOW)
            .map((model) => ({
                label: humanizeModelId(model.id),
                inputModalities: ASSUMED_MODALITIES,
                ...published.get(model.id),
                id: model.id,
                ...opt("efforts", effortsOf(scales.get(model.id))),
            }))
    );
};
