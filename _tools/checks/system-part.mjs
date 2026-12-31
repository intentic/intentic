#!/usr/bin/env node
// A change of the sandbox image's system part (what only a new container takes) is declared in system-changes.json: a release that
// changes it and does not say so would be switched to in a running container it may not run in, or would leave every
// sandbox on the old system part with nobody knowing. lib/system-part.mjs says what the part is and what the numbers do.
// To declare one:
//   node _tools/checks/system-part.mjs --declare "<why, one line>" --needed | --not-needed [--urgent]
// `--needed`: from this release on the program does not work, or not fully, in a container made before the change. Each
// sandbox is then recreated at this update. `--not-needed`: it does, and the change comes with the sandbox's weekly
// restart. `--urgent`: a hole closed or damage stopped; every sandbox is recreated at this update.

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../constants/src/node.mjs";
import { imageTop } from "../scripts/image/image-top.mjs";
import { unplaced } from "../scripts/image/program-layout.mjs";
import { finish } from "./lib/report.mjs";
import {
    composedDockerfile,
    declareSystemChange,
    INPUT_WORDS,
    LEDGER,
    ledgerProblems,
    readLedger,
    revisionsOf,
    systemInputs,
    undeclared,
} from "./lib/system-part.mjs";

const root = repoRoot(import.meta.url);
const args = process.argv.slice(2);
const at = args.indexOf("--declare");

if (at !== -1) {
    const why = args[at + 1]?.trim() ?? "";
    const needed = args.includes("--needed");
    if (why === "" || why.startsWith("--") || needed === args.includes("--not-needed")) {
        console.error('usage: node _tools/checks/system-part.mjs --declare "<why, one line>" --needed | --not-needed [--urgent]');
        process.exit(2);
    }
    const declared = declareSystemChange(root, { why, needed, urgent: args.includes("--urgent") });
    console.log(
        declared
            ? `declared in ${LEDGER}: ${JSON.stringify(readLedger(root).changes.at(-1))}`
            : "nothing of the system part moved since the last declared change",
    );
} else {
    const ledger = readLedger(root);
    const dockerfile = composedDockerfile(root);
    const moved = undeclared(ledger, systemInputs(root, dockerfile));
    // What a copied source of the repository is, for where it lands. The trees are not built here, and none needs it.
    const inspect = (source, from) => {
        const path = join(root, source);
        return from === "trees" || !existsSync(path) ? undefined : statSync(path).isDirectory() ? { entries: readdirSync(path) } : {};
    };
    const { system, needs } = revisionsOf(ledger);
    finish(
        [
            [`${LEDGER} does not read as a ledger`, ledgerProblems(ledger)],
            [
                'the image\'s system part changed and no change says so; declare it with node _tools/checks/system-part.mjs --declare "<why>" --needed | --not-needed [--urgent]',
                moved.map((name) => INPUT_WORDS[name]),
            ],
            [
                "the `runtime` stage writes a path that _tools/scripts/image/program-layout.mjs has no place for, so every sandbox would be recreated for each release; name it there",
                unplaced(imageTop(dockerfile, inspect).touches),
            ],
        ],
        [`system part: change ${String(system)} is the newest and the program needs ${String(needs)}`],
    );
}
