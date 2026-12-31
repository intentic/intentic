import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { isObject } from "../json-object.js";

// The TypeScript a `.vue` file is checked as: the package's own `@vue/language-core` (the one its `vue-tsc` runs), given
// what `vue-tsc` gives it (vue-tsc/index.js), so the native checker reads the same code `vue-tsc` checks. Used twice: by
// the content mapper (mapper.ts), which hands that code to the checker, and by the reader of what the checker said
// (positions.ts), which needs the code's source maps.

// Where a Vue package's checker code lives, absolute: what a mapper process is told in its tsconfig entry.
export interface VueToolchain {
    // The tsconfig the package's own typecheck names: its `vueCompilerOptions` shape the code.
    readonly tsconfig: string;
    readonly languageCore: string;
    readonly typescript: string;
}

export const toolchainOf = (options: JsonValue | undefined): VueToolchain | undefined => {
    if (!isObject(options)) {
        return undefined;
    }
    const { tsconfig, languageCore, typescript } = options;
    return typeof tsconfig === "string" && typeof languageCore === "string" && typeof typescript === "string"
        ? { tsconfig, languageCore, typescript }
        : undefined;
};

interface Snapshot {
    readonly getText: (start: number, end: number) => string;
    readonly getLength: () => number;
    readonly getChangeRange: () => undefined;
}

// What a range of the generated code may report: everything, nothing, or what `shouldReport` lets through by code (and
// counts, for a `<!-- @vue-expect-error -->`).
interface CodeInformation {
    readonly verification?: boolean | { readonly shouldReport?: (source: string | undefined, code: string | number | undefined) => boolean };
}

export interface CodeMapping {
    readonly generatedOffsets: readonly number[];
    readonly lengths: readonly number[];
    // Where the generated text is not as long as its source.
    readonly generatedLengths?: readonly number[];
    readonly data: CodeInformation;
}

export interface SourceMapper {
    readonly toSourceLocation: (generatedOffset: number) => Iterable<readonly [number, CodeMapping]>;
}

interface VirtualCode {
    readonly snapshot: Snapshot;
    readonly mappings: readonly unknown[];
}

interface LanguagePlugin {
    readonly getLanguageId: (fileName: string) => string | undefined;
    readonly createVirtualCode?: (
        fileName: string,
        languageId: string,
        snapshot: Snapshot,
        context: { readonly getAssociatedScript: () => undefined },
    ) => VirtualCode | undefined;
    readonly disposeVirtualCode?: (fileName: string, code: VirtualCode) => void;
    readonly typescript?: {
        readonly getServiceScript: (root: VirtualCode) => { readonly code: VirtualCode; readonly extension: string } | undefined;
    };
}

// The slices of `@vue/language-core` 3 (which re-exports Volar's) and of the TypeScript API read here.
interface LanguageCore {
    readonly createParsedCommandLine: (
        ts: TypeScriptApi,
        host: object,
        configFileName: string,
    ) => { readonly options: object; readonly vueOptions: object };
    readonly createVueLanguagePlugin: (ts: TypeScriptApi, options: object, vueOptions: object, asFileName: (id: string) => string) => LanguagePlugin;
    readonly defaultMapperFactory: (mappings: readonly unknown[]) => SourceMapper;
}
interface TypeScriptApi {
    readonly version: string;
    readonly sys: object;
}

export interface GeneratedCode {
    readonly text: string;
    // `.ts`, `.tsx`, `.js` or `.jsx`: what the component's scripts are written in.
    readonly extension: string;
    readonly mapper: () => SourceMapper;
}

export interface VueCodegen {
    // What the generated code depends on besides the file: the generator, the parser and the options.
    readonly identity: string;
    readonly generate: (fileName: string, content: string) => GeneratedCode;
}

// Sentinel substituted for the relative path to `@vue/language-core/types` in cached virtual code, so two checkouts
// (e.g. `/work` and `/history/worktrees/<id>`) share one Vue code cache and restore each checkout's exact relative path.
export const VUE_TYPES_PLACEHOLDER = "__INTENTIC_VUE_TYPES__";

export const vueTypesRootOf = (languageCore: string): string => join(dirname(languageCore), "types");

/** Mirrors `@vue/language-core`'s `generateGlobalTypesReference` relative path formula. */
export const vueTypesPathFor = (fileName: string, typesRoot: string): string => {
    if (!isAbsolute(typesRoot) || !isAbsolute(fileName)) {
        return typesRoot;
    }
    let rel = relative(dirname(fileName), typesRoot).replaceAll("\\", "/");
    if (rel !== typesRoot && !rel.startsWith("./") && !rel.startsWith("../")) {
        rel = `./${rel}`;
    }
    return rel;
};

const versionAt = (entry: string): string => {
    for (let dir = dirname(entry); ; dir = dirname(dir)) {
        const candidate = join(dir, "package.json");
        if (existsSync(candidate)) {
            const manifest = parseJsonOr(readFileSync(candidate, "utf8"), undefined);
            if (isObject(manifest) && typeof manifest["version"] === "string") {
                return manifest["version"];
            }
        }
        if (dirname(dir) === dir) {
            return "?";
        }
    }
};

// Strips JSONC line/block comments and trailing commas so tsconfig chains can be read without loading `typescript`.
const stripJsonc = (raw: string): string => {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let i = 0; i < raw.length; i += 1) {
        const char = raw[i]!;
        const next = raw[i + 1];
        if (inString) {
            out += char;
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
            out += char;
            continue;
        }
        if (char === "/" && next === "/") {
            i += 2;
            while (i < raw.length && raw[i] !== "\n") {
                i += 1;
            }
            if (i < raw.length) {
                out += "\n";
            }
            continue;
        }
        if (char === "/" && next === "*") {
            i += 2;
            while (i + 1 < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
                i += 1;
            }
            i += 1;
            continue;
        }
        out += char;
    }
    return out.replaceAll(/,\s*([}\]])/gu, "$1");
};

const resolveExtends = (fromConfig: string, spec: string): string | undefined => {
    if (spec.startsWith(".") || isAbsolute(spec)) {
        const base = resolve(dirname(fromConfig), spec);
        for (const candidate of [base, `${base}.json`, join(base, "tsconfig.json")]) {
            if (statSync(candidate, { throwIfNoEntry: false })?.isFile() === true) {
                return candidate;
            }
        }
        return undefined;
    }
    const req = createRequire(fromConfig);
    for (const candidate of [spec, `${spec}.json`, `${spec}/tsconfig.json`]) {
        try {
            return req.resolve(candidate);
        } catch {
            // try next candidate
        }
    }
    return undefined;
};

const isString = (value: JsonValue | undefined): value is string => typeof value === "string";

const extendsSpecsOf = (value: JsonValue | undefined): string[] =>
    isString(value) ? [value] : Array.isArray(value) ? value.filter(isString) : [];

/**
 * Worktree-invariant identity for a Vue project computed in <1 ms without loading `typescript` or `@vue/language-core`:
 * package versions plus the raw contents of `tsconfig` and every config in its `extends` chain. Returns `undefined` when
 * the chain cannot be parsed or specifies custom Vue plugins, so callers fall back to `createVueCodegen`.
 */
export const fastVueIdentity = ({ tsconfig, languageCore, typescript }: VueToolchain): string | undefined => {
    const chain: string[] = [];
    const visited = new Set<string>();
    const walk = (configPath: string): boolean => {
        const abs = resolve(configPath);
        if (visited.has(abs)) {
            return true;
        }
        visited.add(abs);
        let raw: string;
        try {
            raw = readFileSync(abs, "utf8");
        } catch {
            return false;
        }
        const parsed = parseJsonOr(stripJsonc(raw), undefined);
        if (!isObject(parsed)) {
            return false;
        }
        const vueOpts = parsed["vueCompilerOptions"];
        if (isObject(vueOpts) && Array.isArray(vueOpts["plugins"]) && vueOpts["plugins"].length > 0) {
            return false;
        }
        chain.push(raw);
        for (const spec of extendsSpecsOf(parsed["extends"])) {
            const target = resolveExtends(abs, spec);
            if (target === undefined || !walk(target)) {
                return false;
            }
        }
        return true;
    };
    if (!walk(tsconfig)) {
        return undefined;
    }
    return JSON.stringify(["v2", versionAt(languageCore), versionAt(typescript), chain]);
};

export const createVueCodegen = (toolchain: VueToolchain): VueCodegen => {
    const { tsconfig, languageCore, typescript } = toolchain;
    const require = createRequire(import.meta.url);
    // SAFETY: both are resolved from the package's own vue-tsc, of which project.ts takes only major version 3; the
    // members read are the ones vue-tsc itself calls.
    const core = require(languageCore) as LanguageCore;
    const ts = require(typescript) as TypeScriptApi;
    // Only options and vueOptions are needed here; stubbing `readDirectory` avoids walking thousands of files on disk.
    const { options, vueOptions } = core.createParsedCommandLine(ts, { ...ts.sys, readDirectory: () => [] }, tsconfig);
    const plugin = core.createVueLanguagePlugin(ts, options, vueOptions, (id) => id);
    const identity =
        fastVueIdentity(toolchain) ?? JSON.stringify([versionAt(languageCore), dirname(languageCore), ts.version, options, vueOptions]);
    return {
        identity,
        generate: (fileName, content) => {
            const snapshot: Snapshot = {
                getText: (start, end) => content.slice(start, end),
                getLength: () => content.length,
                getChangeRange: () => undefined,
            };
            const root = plugin.createVirtualCode?.(fileName, plugin.getLanguageId(fileName) ?? "vue", snapshot, {
                getAssociatedScript: () => undefined,
            });
            const script = root === undefined ? undefined : plugin.typescript?.getServiceScript(root);
            if (root === undefined || script === undefined) {
                throw new Error(`@vue/language-core generated no script for ${fileName}`);
            }
            const { code, extension } = script;
            const text = code.snapshot.getText(0, code.snapshot.getLength());
            plugin.disposeVirtualCode?.(fileName, root);
            return { text, extension, mapper: () => core.defaultMapperFactory(code.mappings) };
        },
    };
};
