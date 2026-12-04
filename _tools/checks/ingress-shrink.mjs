#!/usr/bin/env node
// Every platform ingress route the last release (lib/last-release.mjs) declared in PLATFORM_INGRESS is still declared,
// with the same method, path and request encoding: `ic`, daemons and edges of that release call it as it was. A new
// shape is a new route beside the old one. How the table is read is lib/ingress-routes.mjs; a route moved on purpose
// says why with `// allow(ingress-shrink): <reason>` above it, and a removal with an `Allow: ingress-shrink — <reason>`
// trailer. Not judged: the fields of a request body, which only a recorded schema could compare.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ingressRoutes, ingressShrinks } from "./lib/ingress-routes.mjs";
import { lastRelease, RELEASE_REF_ENV } from "./lib/last-release.mjs";
import { cannotMeasure, finish } from "./lib/report.mjs";
import { git, root } from "./lib/repo.mjs";

const ROUTES = "_shared/api-contract/src/ingress/routes.ts";

if (!existsSync(join(root, ROUTES))) {
    cannotMeasure(`ingress-shrink: ${ROUTES} is gone; point this check at where PLATFORM_INGRESS lives now`);
}
const headText = readFileSync(join(root, ROUTES), "utf8");
const head = ingressRoutes(headText);
if (head === undefined) {
    cannotMeasure(`ingress-shrink: no \`export const PLATFORM_INGRESS = {\` in ${ROUTES} to read`);
}

const release = lastRelease();
const baseText = release === undefined ? undefined : git("show", `${release}:${ROUTES}`);
if (release === undefined && process.env.CI !== undefined) {
    cannotMeasure(`ingress-shrink: no release tag (vX.Y.Z) to compare ${ROUTES} with; set ${RELEASE_REF_ENV} or fetch the tags`);
}
const base = baseText === undefined ? undefined : ingressRoutes(baseText);

const problems = (base === undefined ? [] : ingressShrinks(base, head, headText.split("\n"))).map(({ name, line, was, now }) =>
    now === undefined
        ? `${ROUTES}  ${name}: ${was} as ${release} declared it is gone`
        : `${ROUTES}:${line}  ${name}: ${was} as ${release} declared it is now ${now}`,
);

finish(
    [
        [
            `A platform ingress route ${release} declared moved or went: machines running that release still call it as it was, so keep the old route and add the new shape beside it`,
            problems,
        ],
    ],
    [
        base === undefined
            ? `platform ingress: ${head.size} routes, and no release that declares them to compare with`
            : `platform ingress: the ${base.size} routes ${release} declared are each still served at the same method, path and request encoding`,
    ],
);
