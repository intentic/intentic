#!/usr/bin/env node
// Checks npm names during release planning and again before publish-npm.sh packs: a new or renamed package needs an
// initial publish before its trusted publisher can be registered, so discovering it after tagging is too late.
// Only a definitive 404 blocks; timeouts, socket errors and 5xx leave availability failures to the publish step.
import { pathToFileURL } from "node:url";
import { publishSet, manifestOf } from "../lib/packages.mjs";

const REGISTRY = "https://registry.npmjs.org/";
// The workflow npm exchanges an OIDC token for, spelled the way `npm trust` wants it: filename only, no path.
const WORKFLOW = "npm-publish.yml";

// The registry's status for one document of a name; only the status is read and the body is dropped.
const status = async (url, headers) => {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    await response.body?.cancel();
    return response.status;
};

// The abbreviated packument (`Accept:` below) is the smallest answer that still tells existence from absence, and the
// registry serves it from the same cache the installer hits. Its 404 is not the last word: after a name's first publish
// npm served the full document for minutes while the abbreviated one still answered 404, cache-busted or not
// (@intentic/keyring, 2026-10-16), so a 404 there is asked again of the full document, which only a name npm has never
// seen also answers 404.
export const known = async ({ name, registry }) => {
    const url = `${registry.replace(/\/?$/, "/")}${name.replaceAll("/", "%2f")}`;
    try {
        if ((await status(url, { accept: "application/vnd.npm.install-v1+json" })) !== 404) {
            return true;
        }
        return (await status(url, { accept: "application/json" })) !== 404;
    } catch {
        // Unanswered, not absent: see the header.
        return true;
    }
};

const main = async () => {
    const dirs = publishSet();
    if (dirs === undefined) {
        console.error("publishable: could not read PUB out of _tools/scripts/lib/packages.sh, the shape changed and this guard needs updating");
        process.exit(1);
    }

    const packages = dirs.map((dir) => {
        const pkg = manifestOf(dir);
        return { name: pkg.name, registry: pkg.publishConfig?.registry ?? REGISTRY, repository: pkg.repository?.url ?? "" };
    });
    const answers = await Promise.all(packages.map(known));
    const missing = packages.filter((_, index) => !answers[index]);

    if (missing.length > 0) {
        // The repository this release publishes from, as `npm trust` spells it: owner/repo out of the manifest's git URL.
        const slug = /github\.com[/:]([^/]+\/[^/.]+)/.exec(missing[0].repository)?.[1] ?? "<owner>/<repo>";
        console.error("the release lane cannot publish these — npm has never seen the name, so no trusted publisher can exist for it:");
        for (const { name } of missing) {
            console.error(`  ${name}`);
        }
        console.error("");
        console.error("a rename creates a new name: the published one keeps its trusted publisher and the new one has none.");
        console.error("either keep the published name, or bootstrap the new one once from an authenticated maintainer machine:");
        console.error("  bash _tools/scripts/release/publish-npm.sh <version> --interactive");
        for (const { name } of missing) {
            console.error(`  npm trust github ${name} --file ${WORKFLOW} --repo ${slug} --allow-publish`);
        }
        process.exit(1);
    }

    console.log(`publishable: npm knows all ${packages.length} names in the publish set`);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
