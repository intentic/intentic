// Leaked reasoning in a model's streamed prose: a server that leaves a model's reasoning in its content (llama.cpp with no
// reasoning format, a template that never split it out) streams `<think>…</think>` as the reply itself. On a turn whose
// profile repairs output fully (pi-output.ts), what opens a text block inside one of these tags is told apart as the
// deltas arrive and shown as thinking, so the person reads the answer, not the model musing. Only a tag that opens the
// block counts, where leaked reasoning sits, so prose that merely mentions a tag is left as written; the extension
// strips the same tags from the message Pi keeps. A tag split across deltas is held back until it is whole, and text
// that only looked like the start of one goes out as it was.

const TAGS = ["think", "thinking", "reasoning", "thought"] as const;
const OPENERS: readonly string[] = TAGS.map((tag) => `<${tag}>`);

export interface ThinkSplit {
    readonly text: string;
    readonly thinking: string;
}

// One push's split as it is gathered.
interface Gathered {
    text: string;
    thinking: string;
}

export interface ThinkFilter {
    readonly push: (delta: string) => ThinkSplit;
    // The end of a text block: what was held back goes out as what it was, and the next block starts afresh.
    readonly flush: () => ThinkSplit;
}

// The longest start of `tag` that `text` ends on.
const partialSuffix = (text: string, tag: string): number => {
    for (let length = Math.min(tag.length - 1, text.length); length > 0; length--) {
        if (text.endsWith(tag.slice(0, length))) {
            return length;
        }
    }
    return 0;
};

export const createThinkFilter = (): ThinkFilter => {
    let held = "";
    // The closing tag while inside one; absent outside.
    let closer: string | undefined;
    // Whether the block has said anything but whitespace yet: a tag after that is prose.
    let spoken = false;
    // Set once a tag closes, so the whitespace a model puts after its reasoning does not open the answer.
    let trimLead = false;
    // Whitespace before anything was said, held until it is known whether a tag or prose follows it.
    let lead = "";

    const said = (piece: string): string => {
        const text = trimLead ? piece.replace(/^\s+/u, "") : piece;
        if (text !== "") {
            trimLead = false;
        }
        if (spoken) {
            return text;
        }
        if (text.trim() === "") {
            lead += text;
            return "";
        }
        spoken = true;
        const opened = lead + text;
        lead = "";
        return opened;
    };

    // Inside a tag: everything up to its closer is reasoning. Answers what follows the closer, or nothing once the delta
    // is used up (a closer split across deltas is held until it is whole).
    const reason = (rest: string, closing: string, split: Gathered): string | undefined => {
        const at = rest.toLowerCase().indexOf(closing);
        if (at >= 0) {
            split.thinking += rest.slice(0, at);
            closer = undefined;
            trimLead = true;
            return rest.slice(at + closing.length);
        }
        const partial = partialSuffix(rest.toLowerCase(), closing);
        split.thinking += rest.slice(0, rest.length - partial);
        held = rest.slice(rest.length - partial);
        return undefined;
    };

    // A `<` before the block said anything: it opens a tag, may yet become one (held), or is only a `<`.
    const opening = (rest: string, split: Gathered): string | undefined => {
        const lower = rest.toLowerCase();
        const opener = OPENERS.find((tag) => lower.startsWith(tag));
        if (opener !== undefined) {
            closer = `</${opener.slice(1)}`;
            lead = "";
            return rest.slice(opener.length);
        }
        if (OPENERS.some((tag) => tag.startsWith(lower))) {
            held = rest;
            return undefined;
        }
        split.text += said("<");
        return rest.slice(1);
    };

    const push = (delta: string): ThinkSplit => {
        const split: Gathered = { text: "", thinking: "" };
        let rest: string | undefined = held + delta;
        held = "";
        while (rest !== undefined && rest !== "") {
            if (closer !== undefined) {
                rest = reason(rest, closer, split);
                continue;
            }
            const lt = spoken ? -1 : rest.indexOf("<");
            if (lt < 0) {
                split.text += said(rest);
                break;
            }
            split.text += said(rest.slice(0, lt));
            rest = spoken ? rest.slice(lt) : opening(rest.slice(lt), split);
        }
        return split;
    };

    return {
        push,
        flush: () => {
            const split = closer === undefined ? { text: said(held), thinking: "" } : { text: "", thinking: held };
            held = "";
            closer = undefined;
            spoken = false;
            trimLead = false;
            lead = "";
            return split;
        },
    };
};
