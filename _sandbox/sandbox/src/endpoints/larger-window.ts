import { errorMessage } from "@intentic/base/errors";
import { derivedModelId, windowRungsFor } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import type { LargerWindow } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { localTolerantFetch } from "../system/tls/local-tls.js";
import type { EndpointCatalog } from "./endpoint-catalog.js";
import { endpointHeaders, unversionedBase } from "./endpoint-config.js";

// A larger context window for one model on the owner's Ollama, without changing how that server is started: a second
// model made from the first, the same weights under a new name with `num_ctx` written into it. It is the only way to a
// larger window through Ollama's OpenAI-compatible API, which takes none per request (endpoint-catalog.ts has the
// finding). It writes to a server that is the owner's, so nothing calls this but the route their press reaches.
//
// POST /api/create {model, from, parameters: {num_ctx}, stream: false}, checked against Ollama v0.40.21: answers
// {"status":"success"} at once, since only a manifest is written (three copies of a 270 MB model left the store at 259
// MB). The copy keeps the original's template, system prompt and other parameters, names it as `details.parent_model`,
// and its /api/show then reports the window as `serving_context_length`. Making one that exists replaces it with the
// same thing. A num_ctx above what the weights were trained for is stored as written and served clamped, which is why
// the rungs are capped before they are offered. A failure is {"error": "..."} with a 4xx or 5xx.

// A manifest write answers in milliseconds; this long is a server that has stopped answering.
const CREATE_TIMEOUT_MS = 30_000;

const CreateErrorSchema = z.object({ error: z.string() });

// Why nothing was made, each a different thing for the owner to do:
//   unknown-model: the connection does not list that model (removed on the server since the page was drawn)
//   not-ollama:    the server is another program, whose window is changed where it runs
//   not-offered:   not one of the windows offered for this model (above what its weights take, or not above its own)
//   failed:        Ollama refused or did not answer, in its own words
export type LargerWindowRefusal =
    | { readonly refused: "unknown-model" | "not-ollama" | "not-offered" }
    | { readonly refused: "failed"; readonly detail: string };

export interface LargerWindowAsk {
    readonly id: string;
    readonly config: EndpointConfig;
    readonly model: string;
    readonly tokens: number;
}

// What Ollama said went wrong, or undefined when the copy was made.
const createOn = async (ask: LargerWindowAsk, derived: string, fetchImpl: typeof fetch): Promise<string | undefined> => {
    let response: Response;
    try {
        response = await fetchImpl(`${unversionedBase(ask.config.baseUrl)}/api/create`, {
            method: "POST",
            headers: { ...endpointHeaders(ask.config), "content-type": "application/json" },
            body: JSON.stringify({ model: derived, from: ask.model, parameters: { num_ctx: ask.tokens }, stream: false }),
            signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
        });
    } catch (error) {
        return `The server did not answer: ${errorMessage(error)}`;
    }
    if (response.ok) {
        return undefined;
    }
    // allow(silent-catch): an error body that is not JSON fails the schema, and the status alone is then what is said.
    const said = CreateErrorSchema.safeParse(await response.json().catch(() => undefined));
    return said.success ? said.data.error : `The server answered ${response.status}`;
};

// Makes the copy and reads the server's list again, so the answer carries the new model with the window the server
// now reports for it (and the catalog's own change hook tells the translator about a model it has not seen).
export const makeLargerWindow = async (
    catalog: EndpointCatalog,
    ask: LargerWindowAsk,
    fetchImpl: typeof fetch = localTolerantFetch,
): Promise<LargerWindow | LargerWindowRefusal> => {
    const row = (await catalog.models(ask.id, ask.config)).models.find((model) => model.id === ask.model);
    if (row === undefined) {
        return { refused: "unknown-model" };
    }
    if (row.servedBy !== "ollama") {
        return { refused: "not-ollama" };
    }
    if (!windowRungsFor(row).includes(ask.tokens)) {
        return { refused: "not-offered" };
    }
    const derived = derivedModelId(row.id, ask.tokens);
    const failure = await createOn(ask, derived, fetchImpl);
    if (failure !== undefined) {
        return { refused: "failed", detail: failure };
    }
    const after = await catalog.models(ask.id, ask.config, { fresh: true });
    // Ollama lists an untagged name as `name:latest`; the id a chat has to name is the listed one.
    const listed = after.models.find((model) => model.id === derived || model.id === `${derived}:latest`);
    return { model: listed?.id ?? derived, catalog: after };
};
