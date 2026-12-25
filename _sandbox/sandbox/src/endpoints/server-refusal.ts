import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";

// Why a server refused a request, in its own words where it gave any.

// The message in an error body, in the shapes OpenAI, Anthropic, Ollama, vLLM and llama.cpp use.
const ErrorMessageSchema = z.union([
    z.object({ error: z.object({ message: z.string() }) }).transform((body) => body.error.message),
    z.object({ error: z.string() }).transform((body) => body.error),
    z.object({ message: z.string() }).transform((body) => body.message),
    z.object({ detail: z.string() }).transform((body) => body.detail),
]);

export const serverWords = (body: string): string | undefined => parseJsonWith(body, ErrorMessageSchema);

// Room for a server's own words in a refusal, never a page of HTML.
const REASON_CHARS = 300;

export const refusalOf = (status: number, body: string): string => {
    // A refusal in no known shape is quoted as it came.
    const words = serverWords(body) ?? body.trim();
    return words === "" ? `the server answered ${status}` : words.slice(0, REASON_CHARS);
};
