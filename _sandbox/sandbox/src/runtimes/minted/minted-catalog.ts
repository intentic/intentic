import type { MintedProvider, MintedVariant } from "@intentic/sandbox-contract/models/provider-specs";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { discoveredCatalog } from "../../agent/models/model-catalog.js";
import { unrankedCatalog } from "../../agent/models/model-discovery.js";
import type { JsonFile } from "../../store/json-file.js";
import type { MintedStore } from "./minted-credentials.js";

// What a minted provider serves, read from the vendor's OpenAI-compatible /models with a connected account's key, on
// the shared discovery ladder (live, last-answered, compile-time floor). Catalog reads use the OpenAI surface
// (`catalogBase`) while turns run on the Anthropic one (`anthropicBase`); one catalog per estate, not per provider,
// since a key minted on one of Z.ai's two estates can't read the other's list.

// display_name isn't part of OpenAI's schema; read where a vendor sends it, its absence renders a label-only row rather
// than an invented name.
const ModelsResponseSchema = z.object({
    data: z.array(z.object({ id: z.string().min(1), display_name: z.string().optional() })),
});

// Short: a minted provider's catalog moves when the vendor ships, not when the user edits anything.
const MODELS_TTL_MS = 60_000;
// A vendor API across the internet, not a model server on the docker host. Long enough for a cold edge, short enough
// that an outage does not hold a picker open.
const DISCOVERY_TIMEOUT_MS = 10_000;

// Non-chat rows a vendor lists beside its chat models; an embedding/etc. model in the picker is a row whose every turn
// fails. Meta lists its whole platform (`sam-3.1`, `muse-image-2.0`, `muse-video-2.0`, `muse-voice-transcribe-1.0`,
// `muse-realtime-voice-1.0`), and with the first of those left in, an image segmenter's 3.1 outranked Spark's 1.3 and
// was the model a fresh Meta conversation opened on. Z.ai sells `glm-image`, `glm-ocr`, `glm-asr-2512` and `cogview-4` beside GLM.
const NOT_CHAT = /embed|whisper|tts|audio|rerank|moderation|image|video|voice|transcribe|realtime|(?:^|[-/])(?:sam|ocr|asr)(?:-|$)|cogview|cogvideo/i;
const isChatModel = (model: Model): boolean => !NOT_CHAT.test(model.id);

// Label for a model with no vendor-published name; the id itself is never touched. A repo-qualified id keeps only its
// last segment.
const labelFor = (id: string): string => (id.split("/").at(-1) ?? "") || id;

// What each GLM model takes in one request, off its own page (docs.z.ai/guides/llm, and docs.z.ai/devpack/tool/codex for
// the exact figure behind "1M"; read 2026-12-22), since /models lists ids alone. A model absent here is unknown, and each
// loop then assumes a window of its own.
const GLM_WINDOWS: ReadonlyMap<string, number> = new Map([
    ...["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.2"].map((id) => [id, 1_048_576] as const),
    ...["glm-5-turbo", "glm-5.1", "glm-5", "glm-4.7", "glm-4.6"].map((id) => [id, 200_000] as const),
]);
const withWindow = (model: Model): Model => {
    const window = GLM_WINDOWS.get(model.id.toLowerCase());
    return model.contextWindow !== undefined || window === undefined ? model : { ...model, contextWindow: window };
};

// /models returns ids in registry iteration order, not a preference, so the order is derived from the ids instead
// (compareUnrankedModelIds, frontier generation first); the head is what a fresh conversation opens on.
const toCatalog = (models: readonly Model[], seed: readonly Model[]): { models: Model[]; default: string } => {
    const catalog = unrankedCatalog(models.filter(isChatModel).map(withWindow));
    // Never empty: the ladder only calls this with a live, persisted, or seed list, and the seed is non-empty for every
    // provider. The fallback covers a filter that removed every row.
    return catalog.models.length > 0 ? catalog : { models: [...seed], default: seed[0]?.id ?? "" };
};

export interface MintedCatalog {
    readonly models: () => Promise<{ models: Model[]; default: string }>;
    // Drops the cached answer; called on connect/disconnect so the picker doesn't serve a stale credential's catalog.
    readonly forget: () => void;
}

export const createMintedCatalog = (input: {
    readonly provider: MintedProvider;
    readonly variant: MintedVariant;
    readonly store: Pick<MintedStore, "credentials">;
    readonly seed: readonly Model[];
    // Last-known-good list; a vendor blip must not empty a working picker, and these APIs are a real network away.
    readonly file: JsonFile<Model[]>;
    readonly fetchImpl?: typeof fetch;
}): MintedCatalog => {
    const fetchImpl = input.fetchImpl ?? fetch;
    const { variant } = input;

    const discover = async (): Promise<Model[]> => {
        // No credential for this estate ⇒ empty list, which the ladder reads as nothing usable and renders the
        // persisted list or seed instead, so an unconnected provider still shows what it would serve.
        const credentials = await input.store.credentials();
        const key = credentials.find((account) => account.variant === variant.id)?.apiKey;
        if (key === undefined) {
            return [];
        }
        const response = await fetchImpl(`${variant.catalogBase}/models`, {
            headers: { authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        }).catch(() => undefined);
        if (response === undefined || !response.ok) {
            return [];
        }
        const parsed = ModelsResponseSchema.safeParse(await response.json().catch(() => undefined));
        if (!parsed.success) {
            return [];
        }
        return parsed.data.data.map((entry) => ({ id: entry.id, label: entry.display_name ?? labelFor(entry.id) }));
    };

    const catalog = discoveredCatalog({
        ttlMs: MODELS_TTL_MS,
        discover,
        idOf: (model) => model.id,
        store: input.file,
        toStored: (models: readonly Model[]) => [...models],
        seed: input.seed,
        fromLive: (models) => toCatalog(models, input.seed),
        fromStored: (models) => toCatalog(models, input.seed),
    });
    return { models: catalog.models, forget: catalog.forget };
};
