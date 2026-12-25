// @ts-check
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { requires } from "@intentic/testing/requires";

const node = Bun.which("node");
const needs = requires(node !== null && Bun.which("git") !== null, "git and Node.js on PATH");
const gitTest = test.skipIf(!needs.runs);
const moduleUrl = new URL("./git-lastmod.mjs", import.meta.url).href;
const first = "2026-01-01T10:00:00+02:00";
const second = "2026-02-01T12:00:00+02:00";
const third = "2026-03-01T10:00:00+02:00";
const sources = [
    "src/pages/pricing.astro",
    "src/pages/docs/index.astro",
    "src/pages/compare/index.astro",
    "src/pages/compare/[slug].astro",
    "src/pages/blog/[slug].astro",
    "content/posts/one-post.md",
    "../site-content/src/compare.ts",
];
/** @type {string} */
let root;
/** @type {string} */
let site;

/**
 * @param {string} source
 * @param {string} text
 */
function writeSource(source, text) {
    const file = join(site, source);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "git-lastmod-"));
    site = join(root, "_site/site");
    git(["-c", "init.templateDir=", "init", "--quiet"]);
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

/**
 * @param {string[]} args
 * @param {string} [date]
 */
function git(args, date) {
    execFileSync(
        "git",
        [
            "-c",
            "user.name=Lastmod Tests",
            "-c",
            "user.email=lastmod-tests",
            "-c",
            "commit.gpgSign=false",
            "-c",
            `core.hooksPath=${join(root, "no-hooks")}`,
            ...args,
        ],
        {
            cwd: root,
            stdio: "ignore",
            env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        },
    );
}

/**
 * @param {string} date
 * @param {string[]} paths
 */
function commit(date, paths = sources) {
    paths.forEach((source) => writeSource(source, `${source} as of ${date}\n`));
    git(["add", "--", "."]);
    git(["commit", "--quiet", "-m", "fixture"], date);
}

/**
 * Each Node process loads the build-time helper from the fixture site's cwd, with its own URL cache.
 * @param {string[]} paths
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {(string | null)[]}
 */
function datesFor(paths, env = {}) {
    if (node === null) {
        throw new Error("Node.js is required to load the build-time helper");
    }
    const code = `
        import { lastModForUrl } from ${JSON.stringify(moduleUrl)};
        const dates = ${JSON.stringify(paths)}.map((pathname) => lastModForUrl(new URL(pathname, "https://intentic.dev").href));
        process.stdout.write(JSON.stringify(dates));
    `;
    return JSON.parse(execFileSync(node, ["--input-type=module", "--eval", code], { cwd: site, encoding: "utf8", env: { ...process.env, ...env } }));
}

gitTest(needs.title("a page dates from its own file, its template and the module its words come from, and from nothing else"), () => {
    const paths = ["/pricing/", "/docs", "/compare/", "/compare/cursor/", "/blog/one-post/", "/blog/missing-post/", "/compare/cursor/nested/", "/missing/"];
    commit(first);
    commit(second, ["../site-content/src/compare.ts", "content/posts/one-post.md"]);
    expect(datesFor(paths)).toEqual([first, first, second, second, second, null, null, null]);
    commit(third, ["src/pages/compare/[slug].astro", "src/pages/pricing.astro"]);
    expect(datesFor(paths)).toEqual([third, first, second, third, second, null, null, null]);
    expect(datesFor(["/pricing/"], { PATH: "" })).toEqual([null]);
});

// Cloudflare builds from one commit, whose date every path would answer with.
gitTest(needs.title("a shallow clone gives no date rather than HEAD's for every page"), () => {
    commit(first);
    commit(second, ["src/pages/pricing.astro"]);
    const shallow = join(root, "shallow");
    execFileSync("git", ["clone", "--quiet", "--depth", "1", `file://${root}`, shallow], { stdio: "ignore" });
    site = join(shallow, "_site/site");
    expect(datesFor(["/docs/", "/pricing/"])).toEqual([null, null]);
});
