import { termHits } from "@intentic/sandbox-contract/schemas/agent-search";

// Splits text into plain/hit runs for highlighting without v-html, since the source text is untrusted. Marks every
// occurrence the filter would have found, by its own rule (agent-search.ts): the words together, else each of them.
export const markSegments = (text: string, needle: string, matchCase = false): readonly { text: string; hit: boolean }[] => {
    const out: { text: string; hit: boolean }[] = [];
    let at = 0;
    for (const { start, end } of termHits(text, needle, matchCase)) {
        if (start > at) {
            out.push({ text: text.slice(at, start), hit: false });
        }
        out.push({ text: text.slice(start, end), hit: true });
        at = end;
    }
    if (at < text.length) {
        out.push({ text: text.slice(at), hit: false });
    }
    return out.length === 0 ? [{ text, hit: false }] : out;
};
