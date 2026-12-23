import { type LocalModelChoice, localModelChoice } from "../../schemas/capabilities.js";

// One curated file of weights, whatever it is for: where it is published, how big it is and what it must hash to.
export type LocalWeights = Omit<LocalModelChoice, "tier">;

// Weights whose terms a reader has to know before taking them: under what, where it is written, and the yearly revenue
// above which a company needs a licence of its own, where there is such a line.
export interface WeightsLicence {
    readonly name: string;
    readonly url: string;
    readonly freeBelowUsd?: number;
}
export interface LocalDecisionModel extends LocalWeights {
    readonly licence: WeightsLicence;
}

/* DECISION MODELS THIS SANDBOX CAN RUN (model-kinds.ts), the one it suggests first. They answer typed questions with
   a probability per option, on llama-server's /v1/systemone, and cannot hold a chat, so they are a list of their own.
   Picked on 100 cases written by hand from the jobs themselves, 8 of them in Polish (2026-12-22, one CPU thread to four,
   on a busy host). Of the 74 a decision model is used for (how heavy a task is, which role a message belongs to, whether a
   loop is done), both got 72; of the answers given at 0.6 or more, d1 got all 65 right. d3 nano is three times slower and
   there for its licence. The rest of that day's field on the same 74: d3 lite 61, Kev 0.8B 51, Laya 46, Julia-1 25. */
export const LOCAL_DECISION_MODELS: readonly LocalDecisionModel[] = [
    {
        id: "LiquidAI/d1-2B-GGUF/d1-2B-Q4_K_M.gguf",
        label: "d1 2B",
        weightsBytes: 1_099_636_928,
        revision: "929bede74eacc1f46df9785207e979717818c639",
        sha256: "cffbc50726df43a4e398253e160e3ea1f36ae9c8707082eabe1744016f97220a",
        licence: { name: "LFM Open License", url: "https://huggingface.co/LiquidAI/d1-2B-GGUF/blob/main/LICENSE", freeBelowUsd: 10_000_000 },
    },
    {
        id: "ggml-org/vllm-d3-nano-GGUF/vllm-d3-nano-Q8_0.gguf",
        label: "d3 nano",
        weightsBytes: 2_552_358_496,
        revision: "f2256dfaff5b8337e8bf67ca064aeef18ee14a79",
        sha256: "a4d7563d9622a4c34cc7276a3381c3e27a25bbf8d4c0f5ee2f1404fc89ce2ab9",
        licence: { name: "Apache 2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
];
// What a decision model is served with: the whole question has to fit in one batch, so this is the server's batch as well
// as its window. The jobs' own states run to a few hundred tokens; at 8,192 the same server held 2.9 GB against 2.1 and
// took 43 s to read a full one (measured on d1 2B, 2026-12-23).
export const LOCAL_DECISION_WINDOW = 2048;
export const localDecisionModel = (id: string): LocalDecisionModel | undefined => LOCAL_DECISION_MODELS.find((choice) => choice.id === id);
/** Any curated file by its id, chat model or decision model: what is pinned, sized and deleted alike. */
export const localWeights = (id: string): LocalWeights | undefined => localModelChoice(id) ?? localDecisionModel(id);
