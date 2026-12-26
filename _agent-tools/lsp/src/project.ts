import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { isObject, type JsonObject } from "./json-object.js";
import type { VueToolchain } from "./vue/codegen.js";

// Which tsconfig projects answer for a file: the ones its package's own `typecheck` script names, since that is the full
// check a change is held to (a `tsconfig.test.json` that also compiles the sources, a `tsconfig.app.json`, two or three
// one after another), and the nearest tsconfig.json where a package names none.

export interface Project {
    readonly tsconfig: string;
    // How the answer names it: the package's name, or its directory.
    readonly name: string;
    // The Vue toolchain its components are read with, or why they cannot be; absent where the project has no Vue.
    readonly vue?: VueToolchain | { readonly unsupported: string } | undefined;
}

const readManifest = (path: string): JsonObject | undefined => {
    if (!existsSync(path)) {
        return undefined;
    }
    const manifest = parseJsonOr(readFileSync(path, "utf8"), undefined);
    return isObject(manifest) ? manifest : undefined;
};

/** What `find` says of the nearest directory it says anything of, from `from` upwards. */
export const above = <T>(from: string, find: (dir: string) => T | undefined): T | undefined => {
    for (let dir = from; ; dir = dirname(dir)) {
        const found = find(dir);
        if (found !== undefined || dirname(dir) === dir) {
            return found;
        }
    }
};

// The nearest tsconfig.json above a file, or the sibling tsconfig.test.json for a test the build config leaves out.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/u;
export const findTsconfig = (fromPath: string): string | undefined => {
    const file = resolve(fromPath);
    return above(dirname(file), (dir) => {
        const candidate = join(dir, "tsconfig.json");
        const tests = join(dir, "tsconfig.test.json");
        return existsSync(candidate) ? (TEST_FILE.test(file) && existsSync(tests) ? tests : candidate) : undefined;
    });
};

const CHECKERS = /(?:^|\/)(tsc|vue-tsc)(?:\.js)?$/u;

/** The projects a `typecheck` script checks, in its order: what follows `-p` for each checker it runs, its default else. */
export const projectsOfScript = (script: string): { readonly project: string; readonly vue: boolean }[] =>
    script.split(/&&|\|\||[;|]/u).flatMap((command) => {
        const words = command.trim().split(/\s+/u);
        const bun = words.findIndex((word, index) => word === "check" && /(?:^|\/)bun$/u.test(words[index - 1] ?? ""));
        const at = bun === -1 ? words.findIndex((word) => CHECKERS.test(word)) : bun;
        if (at === -1) {
            return [];
        }
        const rest = words.slice(at + 1);
        const flag = rest.findIndex((word) => word === "-p" || word === "--project");
        const project = flag === -1 ? rest.find((word) => word.startsWith("--project="))?.slice("--project=".length) : rest[flag + 1];
        return [{ project: project ?? "tsconfig.json", vue: /vue-tsc/u.test(words[at] ?? "") }];
    });

const resolveFrom = (from: string, request: string): string | undefined => {
    try {
        return createRequire(from).resolve(request);
    } catch {
        // not resolvable from there is exactly "not installed there"
        return undefined;
    }
};

/** The version of `name` that code under `dir` gets, or undefined where it has none installed. */
export const installedVersion = (dir: string, name: string): string | undefined => {
    const path = resolveFrom(join(dir, "package.json"), `${name}/package.json`);
    const version = path === undefined ? undefined : readManifest(path)?.["version"];
    return typeof version === "string" ? version : undefined;
};

// The mapper drives `@vue/language-core` as vue-tsc 3 does; another major's calls differ.
const VUE_TSC_MAJOR = "3";

const vueToolchain = (dir: string, tsconfig: string): Project["vue"] => {
    const vueTsc = resolveFrom(join(dir, "package.json"), "vue-tsc/package.json");
    if (vueTsc === undefined) {
        return { unsupported: "vue-tsc is not installed there" };
    }
    const version = readManifest(vueTsc)?.["version"];
    const languageCore = resolveFrom(vueTsc, "@vue/language-core");
    const typescript = resolveFrom(vueTsc, "typescript");
    if (typeof version !== "string" || version.split(".")[0] !== VUE_TSC_MAJOR || languageCore === undefined || typescript === undefined) {
        return { unsupported: `it reads components as vue-tsc ${VUE_TSC_MAJOR} does, and vue-tsc ${String(version)} is installed there` };
    }
    return { tsconfig, languageCore, typescript };
};

const depends = (manifest: JsonObject, name: string): boolean =>
    ["dependencies", "devDependencies"].some((field) => isObject(manifest[field]) && manifest[field][name] !== undefined);

const configAt = (dir: string, project: string): string => {
    const path = resolve(dir, project);
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true ? join(path, "tsconfig.json") : path;
};

/** The projects of the package at `dir`: its typecheck script's, or the tsconfig.json beside its manifest. */
export const projectsOfPackage = (dir: string): Project[] => {
    const manifest = readManifest(join(dir, "package.json"));
    if (manifest === undefined) {
        return [];
    }
    const name = typeof manifest["name"] === "string" ? manifest["name"] : dir;
    const scripts: JsonValue | undefined = manifest["scripts"];
    const script = isObject(scripts) ? scripts["typecheck"] : undefined;
    const named = typeof script === "string" ? projectsOfScript(script) : [];
    const checked = named.length > 0 ? named : [{ project: "tsconfig.json", vue: depends(manifest, "vue-tsc") }];
    return checked.flatMap(({ project, vue }) => {
        const tsconfig = configAt(dir, project);
        return existsSync(tsconfig) ? [{ tsconfig, name, ...(vue ? { vue: vueToolchain(dir, tsconfig) } : {}) }] : [];
    });
};

/** The projects that answer for `file`; none when no tsconfig is its package's or sits above it. */
export const projectsOf = (file: string): Project[] => {
    const nearest = findTsconfig(file);
    const dir = above(dirname(resolve(file)), (at) => (existsSync(join(at, "package.json")) ? at : undefined));
    const named = dir === undefined ? [] : projectsOfPackage(dir);
    // A tsconfig of its own below the package's (a fixture, a nested app) answers for what is under it, unless the
    // package's script checks that one too.
    const nested =
        nearest !== undefined && dir !== undefined && dirname(nearest).startsWith(`${dir}/`) && !named.some(({ tsconfig }) => tsconfig === nearest);
    if (named.length > 0 && !nested) {
        return named;
    }
    return nearest === undefined ? [] : [{ tsconfig: nearest, name: dirname(nearest) }];
};
