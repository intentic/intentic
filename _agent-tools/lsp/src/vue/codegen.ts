import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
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

const versionAt = (entry: string): string => {
    const manifest = parseJsonOr(readFileSync(createRequire(entry).resolve("./package.json"), "utf8"), undefined);
    return isObject(manifest) && typeof manifest["version"] === "string" ? manifest["version"] : "?";
};

export const createVueCodegen = ({ tsconfig, languageCore, typescript }: VueToolchain): VueCodegen => {
    const require = createRequire(import.meta.url);
    // SAFETY: both are resolved from the package's own vue-tsc, of which project.ts takes only major version 3; the
    // members read are the ones vue-tsc itself calls.
    const core = require(languageCore) as LanguageCore;
    const ts = require(typescript) as TypeScriptApi;
    const { options, vueOptions } = core.createParsedCommandLine(ts, ts.sys, tsconfig);
    const plugin = core.createVueLanguagePlugin(ts, options, vueOptions, (id) => id);
    return {
        identity: JSON.stringify([versionAt(languageCore), dirname(languageCore), ts.version, options, vueOptions]),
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
