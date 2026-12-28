import { parseJsonOr } from "@intentic/base/json";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import { tokenEquals } from "../../auth/token-equals.js";
import type { Services } from "../../composition.js";
import { forwardHeaders, REQUEST_REFRAMED, RESPONSE_REFRAMED } from "../../http/forward-headers.js";
import { endpointHeaders, isMistral, versionedBase } from "../endpoint-config.js";
import { ownModelEndpoint } from "../model-endpoints.js";
import { MistralChatSchema, toMistralChat } from "./mistral-chat.js";
import { mistralLevels } from "./mistral-models.js";

/* BETWEEN THE TRANSLATOR AND MISTRAL. A loop that speaks Mistral's own Chat Completions (OpenCode, Pi) or its Responses
   (Codex) goes straight to it. Claude Code goes through the translator, whose requests Mistral refuses or answers worse
   (mistral-chat.ts), and which has no setting for either, so its entry for a Mistral endpoint names this address instead of
   Mistral's (endpoint-translator.ts) and each request is put right here on its way. Answers stream back untouched: the
   translator reads Mistral's thinking parts itself. */

export type MistralRelayDeps = Pick<Services, "capabilities" | "config" | "endpointModels" | "logger">;

const authorizationOf = (config: EndpointConfig): string => new Headers(endpointHeaders(config)).get("authorization") ?? "";

/** Where the translator sends an endpoint's requests, where they have to pass here; undefined sends them to the endpoint itself. */
export const mistralRelayBase = ({ config: { sandbox } }: Pick<Services, "config">, id: string, config: EndpointConfig): string | undefined =>
    // One with no key is refused by Mistral as it stands, and nothing here could tell its requests from a stranger's.
    isMistral(config) && authorizationOf(config) !== "" ? `http://127.0.0.1:${String(sandbox.port)}/mistral-relay/${id}/v1` : undefined;

// Mistral's own shape for a refusal, which is what the translator reads one from.
const failure = (status: number, message: string): Response => Response.json({ object: "error", message, type: "relay_error" }, { status });

// The body as Mistral takes it; one that is no chat request goes as it came, for Mistral to refuse in its own words.
const bodyFor = async ({ endpointModels }: MistralRelayDeps, id: string, config: EndpointConfig, raw: string): Promise<string> => {
    const chat = MistralChatSchema.safeParse(parseJsonOr(raw, undefined));
    if (!chat.success) {
        return raw;
    }
    const row = (await endpointModels.models(id, config)).models.find((model) => model.id === chat.data.model);
    return JSON.stringify(toMistralChat(chat.data, { levels: row === undefined ? [] : mistralLevels(row), reasons: row?.badges?.includes("reasoning") === true }));
};

/** `POST /mistral-relay/{id}/v1/chat/completions`. */
export const mistralRelay =
    (services: MistralRelayDeps, fetchImpl: typeof fetch = fetch) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const id = c.req.param("id") ?? "";
        const config = (await ownModelEndpoint(services, id))?.config;
        // The daemon's address is public, so this door opens only to the endpoint's own key, which reaches Mistral without it.
        // An endpoint that is not here and a wrong key get one answer: neither says which.
        const held = config !== undefined && isMistral(config) ? authorizationOf(config) : "";
        if (config === undefined || held === "" || !tokenEquals(c.req.header("authorization") ?? "", held)) {
            return failure(401, "This door is the model translator's, on a Mistral endpoint's own key.");
        }
        const headers = forwardHeaders(c.req.raw.headers, REQUEST_REFRAMED);
        headers.set("accept-encoding", "identity");
        try {
            const body = await bodyFor(services, id, config, await c.req.text());
            const answer = await fetchImpl(`${versionedBase(config.baseUrl)}/chat/completions`, { method: "POST", headers, body, signal: c.req.raw.signal, redirect: "error" });
            return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers: forwardHeaders(answer.headers, RESPONSE_REFRAMED) });
        } catch (error) {
            if (c.req.raw.signal.aborted) {
                return new Response(null, { status: 499 });
            }
            services.logger.warn({ err: error, endpoint: id }, "mistral relay: Mistral could not be reached");
            return failure(502, `Mistral could not be reached (${error instanceof Error ? error.message : "network error"}).`);
        }
    };
