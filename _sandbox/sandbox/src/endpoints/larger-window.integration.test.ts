import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createEndpointCatalog } from "./endpoint-catalog.js";
import { createEndpointToolCalls } from "./endpoint-tool-calls.js";
import { makeLargerWindow } from "./larger-window.js";

// The one press that writes to the owner's own Ollama: a copy of a model with a larger window written into it. What is
// sent has to be exactly what Ollama's /api/create takes, and nothing may be sent for a window the model cannot have.

const jsonOf = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// A server as a function of the path asked and the JSON sent, in the shape `fetch` has.
const serverOf = (answer: (path: string, body: unknown) => Response): typeof fetch =>
    Object.assign(
        async (url: string | URL | Request, init?: RequestInit): Promise<Response> =>
            answer(new URL(String(url)).pathname, init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body))),
        { preconnect: () => undefined },
    );

const CreateBodySchema = z.object({ model: z.string(), from: z.string(), parameters: z.object({ num_ctx: z.number() }), stream: z.boolean() });

// An Ollama holding models as /api/create leaves them: each with what its weights take and the num_ctx written into
// it, if any. Nothing is loaded, so every window comes from /api/show.
const ollama = (refuseCreate?: string) => {
    const models = new Map<string, { readonly trained: number; readonly numCtx?: number }>([
        ["qwen3:32b", { trained: 40_960 }],
        ["llama3.2:latest", { trained: 131_072 }],
    ]);
    const created: z.infer<typeof CreateBodySchema>[] = [];
    const fetchImpl = serverOf((path, body) => {
        if (path === "/v1/models") {
            return jsonOf({ data: [...models.keys()].map((id) => ({ id })) });
        }
        if (path === "/api/ps") {
            return jsonOf({ models: [] });
        }
        if (path === "/api/show") {
            const model = models.get(z.object({ model: z.string() }).parse(body).model);
            if (model === undefined) {
                return jsonOf({ error: "model not found" }, 404);
            }
            const info = { model_info: { "general.architecture": "test", "test.context_length": model.trained } };
            return jsonOf(model.numCtx === undefined ? info : { ...info, serving_context_length: Math.min(model.numCtx, model.trained) });
        }
        if (path === "/api/create") {
            if (refuseCreate !== undefined) {
                return jsonOf({ error: refuseCreate }, 500);
            }
            const ask = CreateBodySchema.parse(body);
            created.push(ask);
            models.set(ask.model, { trained: models.get(ask.from)?.trained ?? 0, numCtx: ask.parameters.num_ctx });
            return jsonOf({ status: "success" });
        }
        return new Response("not found", { status: 404 });
    });
    return { fetchImpl, created };
};

const CONFIG = { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" as const };

const sandboxWith = async (server: ReturnType<typeof ollama>) => {
    const changed: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), "larger-window-"));
    // The catalog as the daemon serves it, under the tool-call verdicts: a read that must ask again has to pass both.
    const catalog = createEndpointToolCalls(join(dir, "tool-calls"), { fetchImpl: server.fetchImpl }).watch(
        createEndpointCatalog(dir, server.fetchImpl, { onChanged: (id) => void changed.push(id) }),
    );
    // The page that offers the press has read the list already; the translator was told of it then.
    await catalog.models("ollama", CONFIG);
    changed.length = 0;
    const press = (model: string, tokens: number) => makeLargerWindow(catalog, { id: "ollama", config: CONFIG, model, tokens }, server.fetchImpl);
    return { press, changed };
};

test("the press makes a copy of the model with the window written into it, and answers with the server's list read again", async () => {
    const server = ollama();
    const { press, changed } = await sandboxWith(server);

    const made = await press("llama3.2:latest", 65_536);

    // Exactly what Ollama's /api/create takes: the new name, the model it is made from, the one parameter, no stream.
    expect(server.created).toEqual([{ model: "llama3.2:latest-intentic-64k", from: "llama3.2:latest", parameters: { num_ctx: 65_536 }, stream: false }]);
    if ("refused" in made) {
        throw new Error(`refused: ${made.refused}`);
    }
    expect(made.model).toBe("llama3.2:latest-intentic-64k");
    // Read from the server after the copy, not from the list held a moment before: the copy is there, with the window
    // the server now reports for it, and the original still stands at the default.
    const rows = Object.fromEntries(made.catalog.models.map((model) => [model.id, [model.contextWindow, model.contextWindowSource]]));
    expect(rows).toEqual({
        "llama3.2:latest": [4_096, "assumed"],
        "llama3.2:latest-intentic-64k": [65_536, "reported"],
        "qwen3:32b": [4_096, "assumed"],
    });
    // The translator serves only the models it was told of, so a new one has to reach it.
    expect(changed).toEqual(["ollama"]);
});

test("a window is capped at what the weights were trained for, and the copy is named for what it gets", async () => {
    const server = ollama();
    const { press } = await sandboxWith(server);

    // 64k is above qwen3's 40,960: not offered, so nothing is sent.
    expect(await press("qwen3:32b", 65_536)).toEqual({ refused: "not-offered" });
    expect(server.created).toEqual([]);

    // Its top rung is its own maximum.
    const made = await press("qwen3:32b", 40_960);
    expect("refused" in made ? made.refused : made.model).toBe("qwen3:32b-intentic-40k");

    // A copy of the copy is named after the original, not twice over.
    const lesser = await press("qwen3:32b-intentic-40k", 32_768);
    expect(lesser).toEqual({ refused: "not-offered" });
});

test("nothing is made for a model the connection does not list, on a server that is not Ollama, or when Ollama refuses", async () => {
    const { press } = await sandboxWith(ollama());
    expect(await press("gone:latest", 32_768)).toEqual({ refused: "unknown-model" });

    // A vLLM row: a window of its own, no Ollama behind it.
    const vllm = serverOf((path) => (path === "/v1/models" ? jsonOf({ data: [{ id: "small", max_model_len: 8_192 }] }) : new Response("", { status: 404 })));
    const catalog = createEndpointCatalog(await mkdtemp(join(tmpdir(), "larger-window-")), vllm);
    expect(await makeLargerWindow(catalog, { id: "vllm", config: CONFIG, model: "small", tokens: 32_768 }, vllm)).toEqual({ refused: "not-ollama" });

    // Ollama's own words are what the owner is shown.
    const refusing = await sandboxWith(ollama("pull model manifest: file does not exist"));
    expect(await refusing.press("llama3.2:latest", 32_768)).toEqual({ refused: "failed", detail: "pull model manifest: file does not exist" });
});
