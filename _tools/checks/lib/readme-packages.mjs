// The packages `intentic-docs validate` expects a README.md of, found by its own rules, and what it reads off one. The
// CLI lives outside this repository (the documentation extension) and is absent in CI, so package-readmes.mjs asks
// the same question here; package-readmes.test.mjs runs the CLI where it exists and holds the two answers equal.
import { posix } from "node:path";

// A directory holding one of these is a package. The CLI does not know `package.blood` yet, so until it does, a Blood
// package without a page is found here alone.
const MANIFESTS = ["package.json", "Cargo.toml", "pyproject.toml", "go.mod", "package.blood"];
// Never entered: build output and dependency trees.
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "target", ".cache", ".next", "coverage", "vendor", "__pycache__"]);
// A fixture directory belongs to its parent package and is never one itself.
const NON_PACKAGE_SEGMENTS = new Set(["__fixtures__", "__mocks__", "__snapshots__", "__tests__", "fixtures", "test", "tests", "spec"]);
// How far below the repository root a package may sit.
const MAX_DEPTH = 5;

/**
 * The package directory `path` is the manifest of, or undefined. A directory holding two manifests is named by both.
 * A nested repository owns its own packages: git lists none of its files.
 */
export const packageOf = (path) => {
    const dir = posix.dirname(path);
    const parts = dir.split("/");
    const outside = dir === "." || parts.length > MAX_DEPTH || parts.some((part) => part.startsWith(".") || SKIP_DIRS.has(part) || NON_PACKAGE_SEGMENTS.has(part));
    return MANIFESTS.includes(posix.basename(path)) && !outside ? dir : undefined;
};

/** The manifests the package at `dir` may be named by. */
export const manifestsOf = (dir) => MANIFESTS.map((name) => `${dir}/${name}`);

const MARKUP = (text) =>
    text
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_`]+/g, "")
        .replace(/\s+/g, " ")
        .trim();

const isBlockStart = (line) => /^#{1,6}\s/.test(line) || line.startsWith(">") || /^[-*+]\s/.test(line) || line.startsWith("|");

// The prose paragraph directly under the page's H1, as the CLI reads the one-liner; undefined when the page has no H1
// or a heading comes before any prose.
export const leadParagraph = (markdown) => {
    const lines = markdown.split(/\r?\n/);
    const start = lines.findIndex((line) => /^#\s+\S/.test(line));
    if (start === -1) {
        return undefined;
    }
    const paragraph = [];
    let fenced = false;
    for (const line of lines.slice(start + 1)) {
        if (line.startsWith("```")) {
            fenced = !fenced;
            continue;
        }
        const trimmed = line.trim();
        if (fenced || (trimmed === "" && paragraph.length === 0)) {
            continue;
        }
        if (trimmed === "" || (isBlockStart(trimmed) && paragraph.length > 0)) {
            break;
        }
        if (/^#{1,6}\s/.test(trimmed)) {
            return undefined;
        }
        if (!isBlockStart(trimmed)) {
            paragraph.push(trimmed);
        }
    }
    const prose = MARKUP(paragraph.join(" "));
    return prose === "" ? undefined : prose;
};

/** How long a README or a guide may be: a page nobody finishes is a page nobody keeps true. */
export const PAGE_MAX_WORDS = 400;
export const wordsOf = (markdown) => markdown.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

// What is wrong with a package's README.md, given its text (undefined for none), or undefined: `missing`, `no-h1`,
// `no-lead` or `long`.
export const readmeProblem = (markdown) => {
    if (markdown === undefined) {
        return "missing";
    }
    if (!/^#\s+\S/m.test(markdown)) {
        return "no-h1";
    }
    if (leadParagraph(markdown) === undefined) {
        return "no-lead";
    }
    return wordsOf(markdown) > PAGE_MAX_WORDS ? "long" : undefined;
};
