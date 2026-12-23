// The local model tile and the memory its choices ask for: weights this sandbox downloads and serves itself, a chat model
// or one that only takes decisions.
import { LOCAL_DECISION_MODELS, LOCAL_DECISION_WINDOW, localDecisionModel, localWeights } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import {
    LOCAL_MODEL_KV_BYTES_PER_TOKEN,
    LOCAL_MODEL_WINDOW_DEFAULT,
    LOCAL_MODEL_WINDOWS,
    LOCAL_MODELS,
    type LocalModelWindow,
} from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilityCatalogEntry } from "./index.js";

// BINARY gigabytes, written "GB", because every number this feature prints is a memory quantity compared against a
// machine's RAM, and RAM is sold and reported in powers of two. Decimal made the one figure a reader can check against
// their own knowledge wrong — a 32 GB laptop read back "34 GB" — while the figures beside it (a download, a working
// set) are only ever compared with that one.
// One decimal under ten, whole above it: 1.2 against 2.5 decides whether somebody waits for a download; 15 against 16
// decides nothing.
const BYTES_PER_GB = 1024 ** 3;
export const localModelGb = (bytes: number): string => {
    const gb = bytes / BYTES_PER_GB;
    return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
};

// Cache cost of a window, from the contract's measured q8_0 rate: a new rung prices itself rather than needing a row
// here, which is what the hand-written table this replaced could not promise.
const windowLabel = (tokens: LocalModelWindow): string =>
    `${Number(tokens) / 1024}k · ${localModelGb(Number(tokens) * LOCAL_MODEL_KV_BYTES_PER_TOKEN)}`;

// RAM ask computed from the form: the contract's KV rate per token, on top of the chosen weights. Either half missing
// (custom GGUF, unparsed window) leaves its figure and the total undefined; wrong is worse than none.
export interface LocalModelMemory {
    readonly weightsGb: number | undefined;
    readonly windowGb: number | undefined;
    readonly totalGb: number | undefined;
}
// Rounded once, at the end: adding two already-rounded halves is how "2.5 + 4 = 6" gets printed next to a 6.5 GB ask.
const roundGb = (bytes: number): number => {
    const gb = bytes / BYTES_PER_GB;
    return gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10;
};
export const localModelMemory = (config: Readonly<Record<string, string | undefined>>): LocalModelMemory => {
    const model = config["model"] ?? "";
    const weightsBytes = localWeights(model)?.weightsBytes;
    // A decision model is served at its own window, whatever the form's says.
    const tokens = localDecisionModel(model) === undefined ? Number(config["context"] === "custom" ? config["contextTokens"] : config["context"]) : LOCAL_DECISION_WINDOW;
    const windowBytes = Number.isInteger(tokens) && tokens > 0 ? tokens * LOCAL_MODEL_KV_BYTES_PER_TOKEN : undefined;
    return {
        weightsGb: weightsBytes === undefined ? undefined : roundGb(weightsBytes),
        windowGb: windowBytes === undefined ? undefined : roundGb(windowBytes),
        totalGb: weightsBytes === undefined || windowBytes === undefined ? undefined : roundGb(weightsBytes + windowBytes),
    };
};

// The fields of a model that holds a conversation, which a decision model does not.
const HOLDS_CHAT = `model not in [${LOCAL_DECISION_MODELS.map((choice) => `'${choice.id}'`).join(", ")}]`;

// Runs the server inside the sandbox instead of pointing at one; only two real choices (model, window), the rest is
// the daemon's. Memory is quoted in two parts (weights + cache) since one figure hides the window as a free lever.
export const LOCAL_MODEL_ENTRY: CapabilityCatalogEntry = {
    id: "localmodel",
    name: "Local model",
    kind: "localmodel",
    category: "extend",
    icon: "robot",
    description: "A model that runs inside the sandbox: private, free.",
    fields: [
        {
            key: "model",
            label: "Model",
            default: "unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf",
            // Weights alone; the cache is priced on the window field below. Add both for the real RAM ask. Rows and
            // sizes come from the contract's curated list, so the tile cannot quote a size the fit arithmetic and
            // the download estimate disagree with.
            options: [
                ...LOCAL_MODELS.map((choice) => ({
                    value: choice.id,
                    label: `${choice.label}, weights ${localModelGb(choice.weightsBytes)}${choice.tier === "instant" ? " · downloads in a minute, quick jobs only" : ""}`,
                })),
                ...LOCAL_DECISION_MODELS.map((choice) => ({
                    value: choice.id,
                    label: `${choice.label}, weights ${localModelGb(choice.weightsBytes)} · decisions only`,
                })),
                { value: "custom", label: "Custom GGUF (advanced)" },
            ],
            hint: "Downloads once into the workspace, then serves from this sandbox.",
        },
        {
            key: "url",
            label: "GGUF download URL",
            placeholder: "https://huggingface.co/…/resolve/main/model.gguf",
            when: "model == 'custom'",
            hint: "A direct link to a .gguf file.",
        },
        // Used to serve a flat 32k window, under one turn's own cost; it's on the tile now since it's the owner's
        // memory to spend. Each rung's price is its cache cost; options and default come from the contract so
        // daemon and tile can't drift.
        {
            key: "context",
            label: "Conversation window",
            default: LOCAL_MODEL_WINDOW_DEFAULT,
            when: HOLDS_CHAT,
            options: [
                ...LOCAL_MODEL_WINDOWS.map((tokens) => ({ value: tokens, label: windowLabel(tokens) })),
                { value: "custom", label: "Custom" },
            ],
            hint: "64k is the smallest that fits a full agent turn.",
        },
        {
            key: "contextTokens",
            label: "Window in tokens",
            placeholder: "98304",
            when: `context == 'custom' && ${HOLDS_CHAT}`,
            hint: "2,048 to 1,048,576, about 1 GB of RAM per 16k.",
        },
        // Empty is Lean, which every model the sandbox runs itself gets (sandbox-contract models/harness/harness-profile.ts).
        {
            key: "profile",
            label: "Runs as",
            optional: true,
            when: HOLDS_CHAT,
            options: [
                { value: "strong", label: "Full" },
                { value: "standard", label: "Standard" },
                { value: "lean", label: "Lean" },
            ],
            hint: "Empty runs it Lean, as every model on this sandbox's CPU: short instructions and core tools only.",
        },
    ],
    hint: "Runs on this sandbox's CPU, nothing leaves this machine, and it works offline. For a GPU, run Ollama or LM Studio on the host and add it as a model endpoint.",
    guide: {
        steps: [
            "Pick a model and window this machine has the free RAM for, the sum is computed under the form.",
            "It downloads and serves right away, on the CPU, with no rebuild.",
            "Short of memory? A 16k window pinned as the quick model makes commit messages free.",
        ],
    },
};
