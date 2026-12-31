// Pins what daemon-sync-io reads as a call the daemon's loop would wait for: a synchronous fs or process call, or a
// helper of the base's that makes one, in a module main.ts reaches, and not one that says why, a worker's or a suite's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./daemon-sync-io.mjs";

const [rule] = rules;
const SRC = `_sandbox/sandbox/src`;

// What the rule says of each file of a tree, main.ts among them.
const findings = (files) => {
    const tree = { paths: () => Object.keys(files), load: () => {}, read: (path) => files[path] };
    return Object.entries(files)
        .filter(([path]) => rule.subjects(path))
        .flatMap(([path, text]) => rule.find(text, path, { tree }).map(({ line, why }) => `${path.slice(SRC.length + 1)}:${line} ${why.split(`(`)[0]}`));
};
test("a synchronous fs, process or base helper call is a finding, renamed or not", () => {
    assert.deepEqual(
        findings({
            [`${SRC}/main.ts`]: [
                `import { readFileSync as read } from "node:fs";`,
                `import { spawnSync } from "node:child_process";`,
                `import { writeFileAtomicSync } from "@intentic/base/fs";`,
                `read("a");`,
                `spawnSync("ls");`,
                `writeFileAtomicSync("a", "b");`,
            ].join(`\n`),
        }),
        [`main.ts:4 read`, `main.ts:5 spawnSync`, `main.ts:6 writeFileAtomicSync`],
    );
});

test("only what main.ts reaches runs on the loop, and a suite never does", () => {
    const blocking = `import { statSync } from "node:fs";\nstatSync("a");`;
    assert.deepEqual(
        findings({
            [`${SRC}/main.ts`]: `import { a } from "./a.js";\nimport type { B } from "./b.js";\nawait import("./c.js");`,
            [`${SRC}/a.ts`]: blocking,
            [`${SRC}/b.ts`]: blocking,
            [`${SRC}/c.ts`]: blocking,
            [`${SRC}/scan-worker.ts`]: blocking,
            [`${SRC}/a.test.ts`]: blocking,
        }),
        [`a.ts:2 statSync`, `c.ts:2 statSync`],
    );
});

test("a call that says why is excused, and only with a reason", () => {
    const main = (why) => ({ [`${SRC}/main.ts`]: `import { existsSync } from "node:fs";\n// allow(daemon-sync-io):${why}\nexistsSync("a");` });
    assert.deepEqual(findings(main(` boot-only, before the daemon serves`)), []);
    assert.deepEqual(findings(main(``)), [`main.ts:3 existsSync`]);
});
