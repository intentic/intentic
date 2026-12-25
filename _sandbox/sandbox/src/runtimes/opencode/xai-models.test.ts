import { discoverXaiModels } from "./xai-models.js";

const answering = (answers: Readonly<Record<string, { readonly body: unknown; readonly status?: number }>>): typeof fetch =>
    // SAFETY: the discovery reads only a Response off the call.
    (async (url: string | URL) => {
        const { body, status = 200 } = answers[new URL(url).pathname] ?? { body: { data: [] } };
        return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;

const refusing = (message: string, status: number) => ({ "/v1/chat/completions": { body: { error: { message } }, status } });

// A subscription's token can list no models over REST: xAI then names the account's own in its refusal of a made-up id.
test.each<[from: string, answers: Parameters<typeof answering>[0], ids: readonly string[]]>([
    [
        "the model list, without the image and video generators that refuse a chat",
        { "/v1/models": { body: { data: ["grok-imagine-video", "grok-2-image-1212", "grok-4.20", "grok-2-vision-1212"].map((id) => ({ id })) } } },
        ["grok-4.20", "grok-2-vision-1212"],
    ],
    ["the language models where that list is empty", { "/v1/language-models": { body: { models: [{ id: "grok-4.20" }] } } }, ["grok-4.20"]],
    [
        "the ids a refused probe suggests where both are empty",
        refusing("Model not found: xai/intentic-model-probe. Did you mean: grok-4.20-0309-reasoning, grok-4.20-0309?", 404),
        ["grok-4.20-0309-reasoning", "grok-4.20-0309"],
    ],
    ["nowhere, where no answer names any", refusing("internal error", 500), []],
])("xAI's models are read from %s", async (_from, answers, ids) => {
    expect(await discoverXaiModels("tok", answering(answers))).toEqual([...ids]);
});
