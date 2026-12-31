import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { MANUAL_NAME } from "../../../constants/src/test-suites.mjs";
import { packages } from "../../../checks/lib/repo.mjs";
import { discoverTests } from "../suites/discover.ts";
import type { Imports } from "./closure.ts";
import { digest } from "./coverage.ts";
import type { TestFile } from "./measure.ts";

// What a question is about: the sources under the paths asked for, the package they belong to, and the tests that can
// reach them.

const SOURCE = /\.(?:[cm]?tsx?|vue)$/u;
// Not the product: tests, what only tests load, declarations, and what another tool wrote.
const SUPPORT = /\.(?:test|spec|eval)\.|\.testing\.|\.d\.[cm]?ts$|(?:^|\/)(?:testing|fixtures?|__fixtures__|generated|dist|node_modules)\//u;
// How many tests from elsewhere are read for each source, the fewest imports away first.
const NEAREST = 30;
const SKIPPED = ["node_modules", "dist", "generated", ".cache", ".turbo", "out-tsc", "target"];

// A package may itself be called `testing`; only the folders in it say what a file is for.
const inPackage = (path: string): string => path.replace(/^_[^/]+\/[^/]+\//u, "");

/** Whether the repository path is code a test is there to watch, rather than a test or what only tests load. */
export const isSource = (path: string): boolean => SOURCE.test(path) && !SUPPORT.test(inPackage(path));
export const isTestSupport = (path: string): boolean => SUPPORT.test(inPackage(path)) && !/(?:^|\/)(?:generated|dist|node_modules)\//u.test(path);

export interface Asked {
    /** The package's directory, from the repository's top. */
    readonly dir: string;
    readonly name: string;
    /** From the repository's top. */
    readonly sources: readonly string[];
    /** What was asked for, from the repository's top. */
    readonly within: readonly string[];
}

const filesUnder = (path: string): string[] =>
    statSync(path).isDirectory()
        ? readdirSync(path, { withFileTypes: true })
              .filter((entry) => !SKIPPED.includes(entry.name))
              .flatMap((entry) => filesUnder(join(path, entry.name)))
        : [path];

/** Each package the paths (from the repository's top) lie in, with the sources under them; a package folder means its `src`. */
export const askedFor = (top: string, paths: readonly string[]): Asked[] => {
    const byPackage = Map.groupBy(paths, (path) => packages.find(({ name }) => path === name || path.startsWith(`${name}/`)));
    return [...byPackage].map(([owner, within]) => {
        if (owner === undefined) {
            throw new Error(`${within.join(", ")} is in none of the repository's packages`);
        }
        const inside = within.map((path) => (path === owner.name && existsSync(join(top, path, "src")) ? `${path}/src` : path));
        const sources = inside
            .filter((path) => existsSync(join(top, path)))
            .flatMap((path) => filesUnder(join(top, path)))
            .map((path) => relative(top, path))
            .filter(isSource);
        return { dir: owner.name, name: owner.pkg.name, sources: [...new Set(sources)].toSorted(), within };
    });
};

const blobs = new Map<string, string>();
const blobOf = (path: string): string => {
    const known = blobs.get(path) ?? createHash("sha1").update(readFileSync(path)).digest("hex");
    blobs.set(path, known);
    return known;
};

const underAny = (path: string, folders: readonly string[]): boolean => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));

/** What every test of a package runs under, whatever it imports: the packages installed, and what its bunfig.toml preloads. */
export const surroundings = (top: string, dir: string, imports: Imports): string => {
    const config = join(top, dir, "bunfig.toml");
    const text = existsSync(config) ? readFileSync(config, "utf8") : "";
    const preloads = [...text.matchAll(/"(\.[^"]+\.ts)"/gu)].map(([, path = ""]) => join(top, dir, path)).filter((path) => existsSync(path));
    return digest([blobOf(join(top, "pnpm-lock.yaml")), text, ...preloads.flatMap((path) => [...imports.within(path).keys()]).map(blobOf)]);
};

const allTests = (packageDir: string): string[] =>
    discoverTests(
        SKIPPED.map((name) => `**/${name}/**`),
        packageDir,
    ).filter((file) => !MANUAL_NAME.test(file));

/** A file's name without anything after its first dot: what a test and its source share. */
export const stemOf = (path: string): string => basename(path).replace(/\..*$/u, "");

// The sources a test is a test of: those it imports itself, and the one it is named after.
const subjectsOf = (test: string, loads: readonly string[], asked: Asked): string[] =>
    asked.sources.filter((source) => loads.includes(source) || stemOf(source) === stemOf(test));

// A test the question is about: it lies in a folder that was asked for, or beside or under the name of a source that was.
const isAsked = (test: string, subjects: readonly string[], asked: Asked): boolean =>
    underAny(test, asked.within) || subjects.some((source) => stemOf(source) === stemOf(test) || dirname(source) === dirname(test));

/**
 * The package's tests that load any of the sources, by their imports: every one the question is about, and of the rest
 * the nearest to each source. A daemon source is loaded by hundreds, each of which takes seconds to read once.
 */
export const testsReaching = (top: string, asked: Asked, imports: Imports): TestFile[] => {
    const around = surroundings(top, asked.dir, imports);
    const wanted = asked.sources.map((path) => join(top, path));
    const reaching = allTests(join(top, asked.dir)).flatMap((file) => {
        const path = join(top, asked.dir, file);
        const loads = imports.within(path);
        const test = `${asked.dir}/${file}`;
        const named = imports.of(path).map((each) => relative(top, each));
        const subjects = subjectsOf(test, named, asked);
        // One that imports no source at all gets at them its own way (a route, a command), and is about all it reaches.
        const about = subjects.length > 0 || named.some(isSource) ? subjects : undefined;
        return wanted.some((each) => loads.has(each)) ? [{ file, own: isAsked(test, subjects, asked), about, loads }] : [];
    });
    const others = reaching.filter(({ own }) => !own);
    const near = new Set(
        wanted.flatMap((source) => {
            const away = ({ loads }: (typeof others)[number]): number => loads.get(source) ?? Number.POSITIVE_INFINITY;
            return others
                .filter(({ loads }) => loads.has(source))
                .toSorted((a, b) => away(a) - away(b) || a.loads.size - b.loads.size || (a.file < b.file ? -1 : 1))
                .slice(0, NEAREST);
        }),
    );
    return reaching
        .filter((test) => test.own || near.has(test))
        .map(({ file, own, about, loads }) => ({
            file,
            own,
            about,
            key: digest([around, file, ...[...loads.keys()].toSorted().map((each) => `${each}:${blobOf(each)}`)]),
        }));
};

/** Forgets what has not been read for `days`, so the store holds the code people still ask about. */
export const pruneStore = (store: string, days: number): void => {
    const oldest = Date.now() - days * 24 * 60 * 60 * 1000;
    for (const dir of [join(store, "maps"), join(store, "noticed")]) {
        for (const name of existsSync(dir) ? readdirSync(dir) : []) {
            if (statSync(join(dir, name)).mtimeMs < oldest) {
                rmSync(join(dir, name), { force: true });
            }
        }
    }
};
