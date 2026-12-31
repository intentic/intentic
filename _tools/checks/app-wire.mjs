#!/usr/bin/env node
// What the daemon says and the Android app has no word for. The app's core reads the contract in types of its own, written
// once in each of its two languages, and keeps a value it does not know rather than failing: so a tool state, a card or a
// field added for the web reached the phone as nothing at all, and no build said so (on 2026-12-31: a stopped tool call, a
// card offer, a sealed chat). Every word and kind of what the core reads is held against the contract here, and every field
// of an agent and of a transcript's row; what the app leaves out on purpose stands in wire-gaps.json with its reason. The
// other way round too: a call the app makes into the page has to be one the page answers.
import { finish } from "./lib/report.mjs";
import { root } from "./lib/repo.mjs";
import { workingTree } from "./lib/tree.mjs";
import { bloodTypes, leftOut, rustTypes } from "./lib/wire-types.mjs";

const CORE = "_editor/mobile-core";
const GAPS = `${CORE}/wire-gaps.json`;
const LOCK = "_shared/sandbox-contract/contract.lock.json";
const HANDOFF = "_editor/web/src/router/nativeHandoff.ts";
const KOTLIN = /^_editor\/android-app\/app\/src\/main\/kotlin\/.*\.kt$/u;

// What the app draws itself: a field it does not read of these is one the web shows and the phone does not.
const DRAWN = new Set(["AgentSummarySchema", "TranscriptRowSchema"]);

/** The types of every file, a name's with those of another file that has one of the same name. */
const together = (files, read) => {
    const types = new Map();
    for (const text of files) {
        for (const [name, found] of read(text)) {
            types.set(name, [...(types.get(name) ?? []), ...found]);
        }
    }
    return types;
};

/** What each of `roots` (`[type, schema name]`) leaves out of its schema, by what it is. */
export const gapsOf = (types, roots, schemaOf) =>
    new Set(
        roots.flatMap(([type, key]) => {
            const schema = schemaOf(key);
            return schema === undefined ? [] : leftOut(types, type, schema).filter((gap) => DRAWN.has(key) || gap.includes(`"`));
        }),
    );

/** The page's calls that `kotlin` makes and `handoff` does not declare. */
export const unanswered = (kotlin, handoff) => {
    const declared = /export interface IntenticEmbed \{([\s\S]*?)\n\}/u.exec(handoff)?.[1] ?? "";
    const answers = new Set([...declared.matchAll(/^ {4}(\w+)\(/gmu)].map(([, name]) => name));
    return [...new Set(kotlin.flatMap((text) => [...text.matchAll(/intenticEmbed\.(\w+)/gu)].map(([, name]) => name)))].filter((name) => !answers.has(name));
};

if (import.meta.main) {
    const tree = workingTree(root);
    const paths = tree.paths();
    const wire = (ending) => paths.filter((path) => path.startsWith(`${CORE}/src/wire/`) && path.endsWith(ending) && !path.includes("_tests.")).map((path) => tree.read(path));
    const lock = JSON.parse(tree.read(LOCK));
    const api = JSON.parse(tree.read(`${CORE}/src/wire/api.schema.json`));
    const schemaOf = (key) => {
        const [call, half] = key.split(":");
        return half === undefined ? lock[key] : api[call]?.[half];
    };
    // The core's own tests say which type reads which schema.
    const roots = paths
        .filter((path) => path.startsWith(`${CORE}/tests/wire/`))
        .flatMap((path) => [...tree.read(path).matchAll(/checked::<([\w:<>]+)>\(\s*"([^"]+)"/gu)].map(([, type, key]) => [type, key]));
    const rust = gapsOf(together(wire(".rs"), rustTypes), roots, schemaOf);
    const blood = gapsOf(together(wire(".blood"), bloodTypes), roots, schemaOf);
    const known = JSON.parse(tree.read(GAPS) ?? "{}");
    const left = [...new Set([...rust, ...blood])].toSorted();
    const only = (one, other, language) => [...one].filter((gap) => !other.has(gap)).map((gap) => `${gap}  (${language} only)`);
    finish(
        [
            [
                `The daemon says this and the Android app has no word for it (read it in ${CORE}/src/wire, in both languages, and draw it, or say in ${GAPS} why the phone goes without)`,
                left.filter((gap) => known[gap] === undefined),
            ],
            ["The phone's core leaves this out in one of its two languages and reads it in the other", [...only(rust, blood, "Rust"), ...only(blood, rust, "Blood")]],
            [`${GAPS} excuses what the app reads by now, or what the daemon stopped saying: drop the line`, Object.keys(known).filter((gap) => !left.includes(gap))],
            [
                `The app calls the page for something ${HANDOFF} does not answer`,
                unanswered(
                    paths.filter((path) => KOTLIN.test(path)).map((path) => tree.read(path)),
                    tree.read(HANDOFF) ?? "",
                ),
            ],
        ],
        [`app-wire: ${roots.length} shapes the Android app reads, ${Object.keys(known).length} things it leaves out on purpose`],
    );
}
