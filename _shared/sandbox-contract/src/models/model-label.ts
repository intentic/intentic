// How a model id reads when no catalog names it, the same way in the daemon's catalogs and the app's labels: a vendor
// that publishes a name always wins, and this is the one rule for every id that has none.

// Ids whose case is the vendor's, not English's. Title-casing these reads as a typo in a picker row.
const ACRONYMS = new Set(["gpt", "oss", "api"]);

// A release stamp (`-20251001`, `-2025-10-01`) names a build, not the model a person picked.
const DATE_STAMP = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

// A version component spelled as its own segment (`opus-5-5`); longer runs of digits are builds, not versions.
const VERSION_PART = /^\d{1,2}$/;

const titled = (token: string): string => (ACRONYMS.has(token.toLowerCase()) ? token.toUpperCase() : token.charAt(0).toUpperCase() + token.slice(1));

// A version inside a published label: a word of its own ("5.6", "K3.1", "v4") or one hyphened onto a name ("SWE-2").
const LABEL_VERSION = /^[a-z]?\d+(?:\.\d+)*$/i;

/**
 * A model's label with its version left out, for the line it is a release of: "Claude Opus 5.6" → "Claude Opus",
 * "GPT-6.3-Astra" → "GPT Astra", "SWE-2 Flash Medium" → "SWE Flash Medium". A label that is all version is kept.
 */
export const lineLabelOf = (label: string): string => {
    const line = label
        .split(/\s+/)
        .flatMap((word) => {
            const parts = word.split("-");
            const named = parts.filter((part) => !LABEL_VERSION.test(part));
            // Rejoined only where nothing was taken out: "Flash-Lite" is one word, "GPT-6.3-Astra" was three.
            return named.length === parts.length ? [word] : named;
        })
        .filter((word) => word !== "")
        .join(" ");
    return line === "" ? label : line;
};

// The makers whose word opens their models' names. "Opus 5.6" beside a provider's mark says all "Claude Opus 5.6" does.
const MAKERS = ["Claude", "Gemini", "GLM", "GPT", "Grok", "Kimi", "KIMI", "Muse"];

// Words any maker puts on a model or a program, so the maker's is part of the name: "Gemini Pro", "Claude Code".
const SHARED_WORDS = [
    ...["Pro", "Max", "Ultra", "Heavy", "Plus", "Flash", "Mini", "Lite", "Nano", "Fast", "Small", "Medium", "Large"],
    ...["Agent", "Build", "Code", "Coder", "Codex", "Instant", "Latest", "Live", "Preview", "Reasoning", "Thinking"],
    ...["Audio", "Embedding", "Image", "Realtime", "Voice"],
];

// A maker's word with a name of the model's own right after it. A number there is a version ("Gemini 3.8 Flash",
// "GPT-6.3-Astra"), which names nothing by itself; Kimi's K3.1 is a name.
const MAKER_BEFORE_NAME = new RegExp(`^(?:${MAKERS.join("|")})[ -](?!(?:${SHARED_WORDS.join("|")})\\b)(?=[A-Z][a-z\\d])`);

/**
 * A model's label as every picker, chip and card draws it: "Claude Opus 5.6" → "Opus 5.6", "Kimi K3.1 Pro" → "K3.1 Pro",
 * "Gemini Helium" → "Helium". Display only: a hover and a search keep the full name.
 */
export const shortModelLabel = (label: string): string => label.replace(MAKER_BEFORE_NAME, "");

/** The line a model is a release of, in the same compact form: "Claude Opus 5.6" → "Opus", "Gemini 4 Neon" → "Neon". */
export const shortLineLabel = (label: string): string => shortModelLabel(lineLabelOf(label));

/** Raw model id → display label: `claude-opus-5-5` → "Claude Opus 5.5", `gpt-5-codex` → "GPT 5 Codex". */
export const humanizeModelId = (id: string): string => {
    const words: string[] = [];
    let previousVersion = false;
    for (const token of id.replace(DATE_STAMP, "").split("-")) {
        const version = VERSION_PART.test(token);
        if (version && previousVersion) {
            words[words.length - 1] = `${words.at(-1)}.${token}`;
        } else if (token !== "") {
            words.push(titled(token));
        }
        previousVersion = version;
    }
    return words.join(" ");
};
