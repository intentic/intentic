// Which @intentic/* packages an extension's manifest may name, and the findings for one manifest. The same list as the
// `_extensions/**` no-restricted-imports override in .oxlintrc.json, which holds the imports (extension-deps.test.mjs
// keeps the two in step): the extension SDK, what it declares, the wire contract, @intentic/base, which has no
// dependencies of its own and which extension-manifest itself stands on, and (2026-12-04) @intentic/network-protocol, the
// pure intentic-network/2 library the network extension runs a node of and the daemon's contacts will speak.
import { EXTENSION_WIRE } from "../../../_shared/extension-api/src/wire.ts";
import { delivered } from "../../scripts/image/payload.mjs";
import { root } from "./repo.mjs";

export const SHIPPED = [
    "@intentic/base",
    "@intentic/connector-runtime",
    "@intentic/extension-api",
    "@intentic/extension-manifest",
    "@intentic/extension-ui",
    "@intentic/network-protocol",
    "@intentic/sandbox-contract",
];

// Of @intentic/sandbox-contract, the specifiers an extension may import: extension-api's EXTENSION_WIRE, from its source
// so no build is needed. Every other SHIPPED package is allowed with all its subpaths; this one only bare and with these.
export const CONTRACT = "@intentic/sandbox-contract";
export const WIRE = [...EXTENSION_WIRE].sort();

// What a build or a suite stands on and nothing ships: the test kit and the shared compiler settings.
export const BUILD_ONLY = ["@intentic/testing", "@intentic/tsconfig"];

// Each dependency field, and what it may name. An optional dependency is installed with the extension like any other.
export const ALLOWED = {
    dependencies: new Set(SHIPPED),
    peerDependencies: new Set(SHIPPED),
    optionalDependencies: new Set(SHIPPED),
    devDependencies: new Set([...SHIPPED, ...BUILD_ONLY]),
};

const SCOPE = "@intentic/";

// The 1-based line naming `dep` inside `field`'s block, or the field's own line when the name is not found after it.
const lineOf = (lines, field, dep) => {
    const opens = lines.findIndex((text) => text.includes(`"${field}"`));
    const named = lines.findIndex((text, at) => at > opens && text.includes(`"${dep}"`));
    return (named === -1 ? opens : named) + 1;
};

/** `{ line, why }` for one extension manifest's text: every @intentic/* name a field may not hold. */
export const manifestFindings = (text) => {
    const manifest = JSON.parse(text);
    const lines = text.split("\n");
    return Object.entries(ALLOWED).flatMap(([field, allowed]) =>
        Object.keys(manifest[field] ?? {})
            .filter((dep) => dep.startsWith(SCOPE) && !allowed.has(dep))
            .sort()
            .map((dep) => ({ line: lineOf(lines, field, dep), why: `${manifest.name} names ${dep} in ${field}` })),
    );
};

const EXTENSION = /^@intentic\/ext-[^/]+$/;

// Outside _extensions, the packages that may depend on an extension at all, and through which import specifiers. An
// extension is the end of the line: it stands on the SDK and nothing stands on it, apart from its hosts. The web app
// compiles the UI extensions into its bundle (_editor/web/src/extension-host/builtins.ts), so it may name any that ships in
// the image (_extensions/delivery.json): a `registry` one arrives as its own bundle, and one compiled in too would run twice.
// The desktop app's files sidecar runs ONLYOFFICE's browser engine for folders on the user's own disk, with no sandbox,
// through the one entry the extension exports for it: the engine is the extension's (about 3,000 lines it also runs in
// a sandbox), so it stays there, and this keeps a second host from reaching past that entry or a third from appearing.
export const CONSUMERS = new Map([
    ["_editor/web", { extensions: new Set(delivered(root, "image").map((name) => `@intentic/ext-${name}`)), specifiers: undefined }],
    // The desktop app's file server edits Office documents with onlyoffice's own half for a computer, and runs the ChatGPT
    // kit's engine in the app's browser, by the same entries as the browser extension below.
    [
        "_devices/local-files",
        {
            extensions: new Set(["@intentic/ext-chatgpt", "@intentic/ext-onlyoffice"]),
            specifiers: new Set([
                "@intentic/ext-chatgpt/kit",
                "@intentic/ext-chatgpt/kit/chatgpt",
                "@intentic/ext-chatgpt/kit/chatgpt/testing",
                "@intentic/ext-onlyoffice/local-office",
            ]),
        },
    ],
    // The desktop app mounts the Passwords app on this computer's own vault, over its Tauri port. The package is no
    // extension any more (no sandbox hosts Passwords), but stays on the extension SDK, and this is its one entry.
    ["_editor/desktop-app", { extensions: new Set(["@intentic/ext-passwords"]), specifiers: new Set(["@intentic/ext-passwords/app"]) }],
    // (2026-11-26) The owner's browser extension runs the ChatGPT kit's engine in their own Chrome, through the kit's
    // entries: the engine is the chatgpt extension's (about 2,800 lines its backend also runs in a sandbox account's
    // browser), as ONLYOFFICE's is onlyoffice's, so it stays there rather than in a shared package an extension may not
    // name.
    [
        "_devices/webext",
        {
            extensions: new Set(["@intentic/ext-chatgpt"]),
            specifiers: new Set(["@intentic/ext-chatgpt/kit", "@intentic/ext-chatgpt/kit/chatgpt", "@intentic/ext-chatgpt/kit/chatgpt/testing"]),
        },
    ],
]);

/** `{ line, why }` for a manifest outside _extensions, in `dir`: every extension it names that CONSUMERS does not allow it. */
export const consumerFindings = (text, dir) => {
    const manifest = JSON.parse(text);
    const lines = text.split("\n");
    const allowed = CONSUMERS.get(dir);
    return Object.keys(ALLOWED).flatMap((field) =>
        Object.keys(manifest[field] ?? {})
            .filter((dep) => EXTENSION.test(dep) && !allowed?.extensions.has(dep))
            .sort()
            .map((dep) => ({ line: lineOf(lines, field, dep), why: `${manifest.name} names the extension ${dep} in ${field}` })),
    );
};

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'](@intentic\/ext-[^"']+)["']/g;

/** `{ line, why }` for a source file of a CONSUMERS package: every extension specifier outside its allowed set. */
export const specifierFindings = (text, specifiers) =>
    text
        .split("\n")
        .flatMap((line, at) =>
            [...line.matchAll(SPECIFIER)].filter((match) => !specifiers.has(match[1])).map((match) => ({ line: at + 1, why: `imports ${match[1]}` })),
        );
