// The app's word table (`state/Vocabulary.kt`) against the web's (`workbench/views/vocabulary.ts`): one name is one
// thing on both, said by the same catalog key in either column. (2026-12-28) A hands-off sandbox's phone said "Land
// now" where its web board said "Accept".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../../../_tools/constants/src/node.mjs";
import { resourceName } from "./lib/messages.mjs";

const root = repoRoot(import.meta.url);
const web = readFileSync(join(root, `_editor/web/src/workbench/views/vocabulary.ts`), `utf8`);
const app = readFileSync(join(root, `_editor/android-app/app/src/main/kotlin/dev/intentic/app/state/Vocabulary.kt`), `utf8`);

// Rows only the app keeps in its table; the web words these beside the views that say them.
const APPS_OWN = [`askAgain`, `mode`, `modeNote`, `moreSettings`, `steer`, `stop`];

const rowsIn = (text, from, to, row) => {
    const start = text.indexOf(from);
    assert.notEqual(start, -1, `no ${from}`);
    return new Map([...text.slice(start, text.indexOf(to, start)).matchAll(row)].map(([, name, key]) => [name, key]));
};
const webRows = (column) => rowsIn(web, `const ${column} = (): Vocabulary => ({`, `\n});`, /^ {4}(\w+): t\(`([\w.]+)`\),$/gm);
const appRows = (column) => rowsIn(app, `    ${column}(`, `\n    ),`, /^ {8}(\w+) = R\.string\.(\w+),$/gm);

for (const [webColumn, appColumn] of [
    [`developer`, `DEVELOPER`],
    [`maker`, `MAKER`],
]) {
    test(`the app's ${appColumn} words are the web's ${webColumn} ones`, () => {
        const said = webRows(webColumn);
        const ours = appRows(appColumn);
        assert.ok(ours.size > APPS_OWN.length, `read ${ours.size} rows`);
        assert.deepEqual([...ours.keys()].filter((name) => !said.has(name)).toSorted(), APPS_OWN);
        for (const [name, resource] of ours) {
            if (said.has(name)) {
                assert.equal(resource, resourceName(said.get(name)), name);
            }
        }
    });
}
