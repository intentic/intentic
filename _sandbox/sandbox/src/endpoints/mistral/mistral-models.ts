import { kindsByName } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { compareUnrankedModelIds } from "@intentic/sandbox-contract/models/model-order";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { opt } from "../../opt.js";

// What Mistral's own list says of each model (GET /v1/models, docs.mistral.ai/api/endpoint/models), and the one thing it
// leaves out: which thinking levels a reasoning model takes.

// The `reasoning_effort` values each reasoning model takes (docs.mistral.ai/inference/conversations/reasoning and the model
// cards, with models.dev for the Mistral 5 preview; read 2026-12-28). Any other value is a 400, and so is the field itself
// on a model that does not reason ("reasoning_effort is not enabled for this model"). `none` turns thinking off; a model
// without it always thinks. A reasoning model matching no row here is sent no level and thinks at Mistral's default.
const LEVELS: readonly (readonly [RegExp, readonly string[]])[] = [
    [/^mistral-large-4(?:-|$)/, ["low", "medium", "high"]],
    [/^mistral-small-(?:2603|4)(?:-|$)/, ["none", "high"]],
    [/^mistral-medium-(?:2604|3-5)(?:-|$)/, ["none", "high"]],
    [/^mistral-5-/, ["low", "high", "max"]],
    [/^zai-glm-5-[34](?:-|$)/, ["low", "high", "max"]],
    [/^deepseek-v4-1-flash(?:-|$)/, ["none", "low", "high", "max"]],
];

const OFF = "none";

const levelsNamed = (names: readonly string[]): readonly string[] => LEVELS.find(([pattern]) => names.some((name) => pattern.test(name)))?.[1] ?? [];

/** Every `reasoning_effort` Mistral takes for a catalog row, `none` included where thinking can be turned off; empty for a model to send none. */
export const mistralLevels = (row: Pick<Model, "id" | "foldedInto" | "badges">): readonly string[] =>
    row.badges?.includes("reasoning") === true ? levelsNamed([row.foldedInto ?? row.id, row.id]) : [];

// Its fields are independent: one this build cannot read leaves the others standing, and an id alone is a usable model.
const flag = z.boolean().optional().catch(undefined);
const CardSchema = z.object({
    id: z.string().min(1),
    // The model an id stands for: `mistral-large-latest` and `mistral-large-4` are rows of their own, both named for the
    // model they run (simonw/llm-mistral#23 holds a whole answer).
    name: z.string().min(1).optional().catch(undefined),
    type: z.string().optional().catch(undefined),
    max_context_length: z.number().int().positive().optional().catch(undefined),
    // An ISO date once the model is on its way out.
    deprecation: z.string().optional().catch(undefined),
    capabilities: z
        .object({ completion_chat: flag, function_calling: flag, reasoning: flag, vision: flag, audio_transcription: flag })
        .optional()
        .catch(undefined),
});
type Card = z.infer<typeof CardSchema>;

const ListSchema = z.object({ data: z.array(z.unknown()) });
const cardsOf = (body: unknown): Card[] =>
    (ListSchema.safeParse(body).data?.data ?? []).flatMap((entry) => {
        const card = CardSchema.safeParse(entry);
        return card.success ? [card.data] : [];
    });

// What a model that holds no chat gives back. Its transcription takes OpenAI's request; its speech does not (a `voice_id`
// in, base64 JSON out), so a voice is listed as something nothing here asks for, as its OCR and moderation are.
const producesOf = ({ id, capabilities }: Card): readonly string[] => {
    if (capabilities?.completion_chat === true) {
        return ["text"];
    }
    if (capabilities?.audio_transcription === true) {
        return ["transcription"];
    }
    const named = kindsByName(id);
    return capabilities?.completion_chat === undefined ? named : named.filter((kind) => kind === "embeddings");
};

// The row a model is listed under where several ids run it: the id it is named for, else one that will not move to
// another model later.
const headOf = (cards: readonly Card[]): Card | undefined => cards.find((card) => card.id === card.name) ?? cards.find((card) => !card.id.endsWith("-latest")) ?? cards[0];

// Mistral stamps its ids with a year and month (`mistral-medium-2604`), which the shared order would read as version 2604.
const STAMP = /-(\d{4})$/;
const undated = (id: string): string => id.replace(STAMP, "");
const stampOf = (id: string): number => Number(STAMP.exec(id)?.[1] ?? 0);

// A retiring model stands under every other, then the shared order, then the newer of two builds.
const byStanding = (left: Card, right: Card): number =>
    Number(left.deprecation !== undefined) - Number(right.deprecation !== undefined) ||
    compareUnrankedModelIds(undated(left.id), undated(right.id)) ||
    stampOf(right.id) - stampOf(left.id);

const rowOf = (card: Card, head: Card): Model => {
    const produces = producesOf(card);
    const text = produces.includes("text");
    const reasons = text && card.capabilities?.reasoning === true;
    const efforts = reasons ? levelsNamed([head.id, card.id]).filter((level) => level !== OFF) : [];
    return {
        id: card.id,
        label: card.id,
        ...(card.max_context_length === undefined ? {} : { contextWindow: card.max_context_length, contextWindowSource: "reported" }),
        ...(text ? opt("acceptsImages", card.capabilities?.vision) : { produces: [...produces] }),
        ...(efforts.length === 0 ? {} : { efforts }),
        ...(reasons ? { badges: ["reasoning"] } : {}),
        ...(text && card.capabilities?.function_calling === false ? { helperOnly: "no-tool-calls" } : {}),
        ...(card === head ? {} : { foldedInto: head.id }),
    };
};

/** Mistral's list as catalog rows, one per model for a picker, its other ids folded into it and still runnable. */
export const mistralRows = (body: unknown): Model[] => {
    const cards = cardsOf(body);
    // A fine-tune keeps a row of its own whatever it is named.
    const modelOf = (card: Card): string => (card.type === "fine-tuned" ? card.id : (card.name ?? card.id));
    const heads = new Map([...Map.groupBy(cards, modelOf)].map(([name, group]) => [name, headOf(group)] as const));
    return cards.toSorted(byStanding).map((card) => rowOf(card, heads.get(modelOf(card)) ?? card));
};
