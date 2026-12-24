import { z } from "zod";

// Why a server refused a request, in its own words where it gave any: OpenAI's `{error: {message}}`, which most of them
// answer with, a bare `{error}`, or whatever else it said.

const ErrorSchema = z.object({ error: z.union([z.string(), z.object({ message: z.string() })]) });

// Room for a server's own words in a refusal, never a page of HTML.
const REASON_CHARS = 300;

export const refusalOf = (status: number, body: string): string => {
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
