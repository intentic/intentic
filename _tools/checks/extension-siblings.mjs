#!/usr/bin/env node
// Only the listed standalone extension repos may live under the workspace's extensions/.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { finish } from "./lib/report.mjs";
import { repoRoot } from "../constants/src/node.mjs";

// logs, needs, scrub and windows-apps are tracked by the workspace repo; the rest are nested clones of their own extension
// repositories. An extension delivered by the registry whose source is this repository's lives in _extensions.
const ALLOWED = new Set([
    `logs`,
    `needs`,
    `scrub`,
    `windows-apps`,
    `intentic-saldeo`,
    `acceptance`,
    `deployments`,
    `documentation`,
    `e-urzad`,
    `example`,
    `issues`,
    `knowledge`,
    `maintenance`,
    `prawo`,
    `workflows`,
]);

const extensionsDir = join(repoRoot(import.meta.url), `..`, `extensions`);
if (!existsSync(extensionsDir)) {
    console.log(`extension-siblings: no workspace extensions/ beside intentic`);
    process.exit(0);
}

// A folder with nothing but an install in it is what git leaves of an extension that moved out, not an extension.
const present = readdirSync(extensionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(`.`))
    .map((entry) => entry.name)
    .filter((name) => readdirSync(join(extensionsDir, name)).some((entry) => entry !== `node_modules`));

const stale = present.filter((name) => !ALLOWED.has(name));
finish(
    [[`these directories under extensions/ are not allowed`, stale.map((name) => `${name}/ — rm -rf extensions/${name}`)]],
    [`extensions/: ${present.length} director${present.length === 1 ? `y` : `ies`}, each allowed`],
);
