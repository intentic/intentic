// A model is named one way: the provider catalog's label, through providerCatalog.modelLabelFor in the app and the
// contract's humanizeModelId wherever a catalog names nothing. A `label ?? model` falls back to the raw id instead,
// which is how `claude-opus-5-5` reached screens that meant "Claude Opus 5.5"; this recognizes that shape anywhere.
import { TEST_FILE } from "./lib/repo.mjs";

// A label, a display name or a published name, handed a model id when it is missing.
const RAW_ID_FALLBACK = /\b(?:label|displayName|display_name)\s*(?:\?\?|\|\|)\s*[\w.?]*(?:\bmodel(?:Id)?|\.model(?:Id)?|model\.id)\b/;

const rawIdFallbacks = (text) => text.split("\n").flatMap((line, index) => (RAW_ID_FALLBACK.test(line) ? [{ line: index + 1, why: "", quote: line.trim() }] : []));

export const rules = [
    {
        id: "model-labels",
        subjects: (path) => /\.(?:ts|vue|mjs)$/.test(path) && !TEST_FILE.test(path) && !path.startsWith("refs/") && path !== "_tools/checks/model-labels.mjs",
        allow: false,
        find: rawIdFallbacks,
        heading: "A model label falls back to its raw id: name it with modelLabelFor(provider, id) in the app, or humanizeModelId(id) where no catalog applies",
    },
];
