import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { errorMessage, networkCodeOf } from "@intentic/base/errors";
import { z } from "zod";
import { UnusableAnswerError } from "../../engines/role-answer.js";
import type { DecisionAnswers, DecisionRequest } from "../../engines/decision.js";
import { localTolerantFetch } from "../../system/tls/local-tls.js";
import { endpointHeaders, versionedBase } from "../endpoint-config.js";

// Asking a decision model: POST {base}/systemone, TypeSafe's API, which every server of these models this sandbox can
// reach speaks: llama.cpp (tools/server/README.md, since 2026-10-02), Ollama from 0.35, LM Studio, Jev's own service and
// OpenRouter, which puts OpenAI's, Google's and the rest behind it. One request carries what to judge (`state`) and the
// typed questions; the answer names an option for each, with the probability every option got. Nothing is generated.

// A server that is not up, or is still loading its model: worth asking again, unlike a refusal.
export class DecisionServerAsleepError extends Error {}

const ChoiceSchema = z.object({
    type: z.literal("choice"),
    choice: z.string(),
    probabilities: z.record(z.string(), z.number()).optional(),
    confidence: z.number().optional(),
});
const ResponseSchema = z.object({ answers: z.record(z.string(), z.unknown()) });
const ErrorSchema = z.object({ error: z.union([z.string(), z.object({ message: z.string() })]) });

// Room for a server's own words in a refusal, never a page of HTML.
const REASON_CHARS = 300;

const refusalOf = (status: number, body: string): string => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        // allow(silent-catch): a refusal that is not JSON is quoted as it came.
        parsed = undefined;
    }
    const said = ErrorSchema.safeParse(parsed);
    const words = said.success ? (typeof said.data.error === "string" ? said.data.error : said.data.error.message) : body.trim();
    return words === "" ? `the server answered ${status}` : words.slice(0, REASON_CHARS);
};

const answersOf = (request: DecisionRequest, body: unknown): DecisionAnswers => {
    const parsed = ResponseSchema.safeParse(body);
    if (!parsed.success) {
        throw new UnusableAnswerError("answered in a shape no decision comes in");
    }
    return Object.fromEntries(
        Object.entries(request.questions).map(([id, question]) => {
            const answer = ChoiceSchema.safeParse(parsed.data.answers[id]);
            if (!answer.success || !Object.hasOwn(question.options, answer.data.choice)) {
                throw new UnusableAnswerError(`gave no answer to "${id}"`);
            }
            const { choice, probabilities, confidence } = answer.data;
            // The chosen option's own probability, which is what the threshold was measured on; a server that publishes
            // neither is taken at its word, as a text model's one-word answer is.
            return [id, { choice, probability: probabilities?.[choice] ?? confidence ?? 1 }];
        }),
    );
};

export interface SystemOneOptions {
    readonly signal: AbortSignal;
    readonly fetchImpl?: typeof fetch;
}

/** One request to one decision model: an option for every question, or a throw saying why not. */
export const askSystemOne = async (config: EndpointConfig, model: string, request: DecisionRequest, options: SystemOneOptions): Promise<DecisionAnswers> => {
    const response = await (options.fetchImpl ?? localTolerantFetch)(`${versionedBase(config.baseUrl)}/systemone`, {
        method: "POST",
        headers: { ...endpointHeaders(config), "content-type": "application/json" },
        body: JSON.stringify({
            model,
            state: request.state,
            questions: Object.fromEntries(
                Object.entries(request.questions).map(([id, { instructions, options: criteria }]) => [id, { type: "choice", instructions, criteria }]),
            ),
        }),
        signal: options.signal,
    }).catch((error: unknown) => {
        options.signal.throwIfAborted();
        throw new DecisionServerAsleepError(`the server is not answering (${networkCodeOf(error) ?? errorMessage(error)})`);
    });
    if (response.status === 503) {
        throw new DecisionServerAsleepError("the model is still loading");
    }
    if (!response.ok) {
        const said = refusalOf(response.status, await response.text());
        // The question's fault, too long for one read for instance, and no reason to leave the model unasked the next time.
        throw response.status === 400 || response.status === 413 ? new UnusableAnswerError(said) : new Error(said);
    }
    return answersOf(request, await response.json());
};
