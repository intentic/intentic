// The editor catalog's `shared.*` section holds nouns, and states a thing is in, that every feature says with one
// meaning: a key's namespace says who owns its meaning, so the same English is no reason to share one. Verbs go to the
// kit's `ui.action.*`; a phrase goes to the feature whose sentence it belongs to. The rule itself, and why each shape
// is refused, is `lib/shared-nouns.mjs`.
import { parseCatalog } from "./lib/catalog.mjs";
import { sharedFindings } from "./lib/shared-nouns.mjs";

const EDITOR = "_editor/web/src/app/i18n/locales/en.json";
const KIT = "_editor/ui/src/i18n/locales/en.json";

// A shared message that trips the rule and is right where it stands, with the reason. A catalog is JSON, so the
// `// allow(i18n-shared): …` pragma has nowhere to sit; this is its place. An entry that stops excusing anything is
// itself a finding, so the list cannot outlive what it excuses.
const ALLOWED = {
    "shared.needs": "the awaiting state's name (Needs you): the reader is the only `you` it can mean, so the board, the switcher and the menu say it the same",
};

const parsed = (path, text) => {
    const { tree, problem } = parseCatalog(path, text ?? "");
    if (problem !== undefined) {
        throw new Error(problem);
    }
    return tree;
};

export const rules = [
    {
        id: "i18n-shared",
        subjects: (path) => path === EDITOR,
        allow: false,
        // The kit's verbs are what a shared message may not repeat.
        crossFile: true,
        brings: (path) => (path === KIT ? [EDITOR] : []),
        find: (text, path, { tree }) => {
            const { shared } = parsed(path, text);
            if (!(shared instanceof Object)) {
                throw new Error(`${EDITOR}: no \`shared\` section to judge`);
            }
            const actions = Object.values(parsed(KIT, tree.read(KIT)).action ?? {}).filter((message) => !(message instanceof Object));
            return sharedFindings(shared, actions, ALLOWED).map((why) => ({ why }));
        },
        heading: "a shared.* message that is not a noun phrase (move a verb to ui.action.*, a phrase to its feature)",
    },
];
