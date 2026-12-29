#!/usr/bin/env node
// The Android app says the web's words, by key (`_editor/android-app/strings.keys`), so a word no web view says any more is
// one the web moved on from and the app kept. On 2026-12-28 its session menu still explained itself in ten sentences the
// web's had dropped. What the app alone says (a notification's Reply, a shortcut on the home screen) stands in that list
// under OWN.
import { finish } from "./lib/report.mjs";
import { root } from "./lib/repo.mjs";
import { workingTree } from "./lib/tree.mjs";

const KEYS = "_editor/android-app/strings.keys";
const OWN = "# ONLY THE APP SAYS THESE";
const KIT = "_editor/ui/";
const SOURCE = /^_editor\/(?:web|ui)\/src\/.*\.(?:vue|ts)$/u;
const NOT_A_VIEW = /\.(?:test|d)\.ts$/u;

// Any quoted key says it, called at once or carried by a table to a `t(row.label)`; a line that opens as prose does not,
// nor any line of a comment that goes on over several.
const PROSE = /<!--[\s\S]*?--!?>|^\s*(?:\/\*[\s\S]*?\*\/|\/\/.*$)/gmu;
const QUOTED = /[`"']([a-z]\w*(?:\.\w+)+)[`"']/giu;
const PREFIX = /`([a-z]\w*(?:\.\w+)*\.)\$\{/giu;

/** The keys of `list` (strings.keys' text) that none of `sources`, `[path, text]`, says, each with its line there. */
export const leftBehind = (list, sources) => {
    const lines = list.split("\n").map((line) => line.trim());
    const own = lines.findIndex((line) => line.startsWith(OWN));
    const shared = new Map(lines.slice(0, own === -1 ? undefined : own).flatMap((key, index) => (key === "" || key.startsWith("#") ? [] : [[key, index + 1]])));
    const prefixes = new Set();
    for (const [path, text] of sources) {
        const mount = path.startsWith(KIT) ? "ui." : "";
        const code = text.replace(PROSE, "");
        for (const [, key] of code.matchAll(QUOTED)) {
            shared.delete(key);
            shared.delete(mount + key);
        }
        for (const [, prefix] of code.matchAll(PREFIX)) {
            prefixes.add(mount + prefix);
        }
    }
    return [...shared].filter(([key]) => ![...prefixes].some((prefix) => key.startsWith(prefix))).map(([key, line]) => ({ key, line }));
};

if (import.meta.main) {
    const tree = workingTree(root);
    const paths = tree.paths().filter((path) => SOURCE.test(path) && !NOT_A_VIEW.test(path));
    const left = leftBehind(tree.read(KEYS) ?? "", paths.map((path) => [path, tree.read(path)]));
    finish(
        [
            [
                `A word the Android app still says and no web view does (say what the web says there now, or nothing; one that is the app's alone goes under "${OWN}")`,
                left.map(({ key, line }) => `${KEYS}:${line}  ${key}`),
            ],
        ],
        [`app-words: ${paths.length} files read, every word the app shares with the web is still said there`],
    );
}
