#!/usr/bin/env node
// Brings the listed first-party extensions the demo runs into vendor/, at the commits vendor/extensions.json pins:
// each one's manifest and built UI bundle (gitignored, fetched before every build).
//
//   node scripts/sync-extensions.mjs                       # from GitHub, at the pinned shas
//   node scripts/sync-extensions.mjs --local ../../../extensions   # from local checkouts, one directory per extension
//
// A pin is the registry's own commit for that extension: the demo runs exactly the bytes an install would.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const vendor = join(here, "..", "vendor");
const pins = JSON.parse(readFileSync(join(vendor, "extensions.json"), "utf8"));

const localAt = process.argv.indexOf("--local");
const local = localAt === -1 ? undefined : process.argv[localAt + 1];
if (localAt !== -1 && local === undefined) {
    console.error("--local needs the directory holding one checkout per extension");
    process.exit(2);
}

const SHA = /^[0-9a-f]{40}$/;

// A token lifts GitHub's 60-requests-an-hour anonymous limit, which is per IP and so is shared by every job on a
// runner host; absent is fine, since the files themselves come from raw.githubusercontent.
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
const headers = token === undefined || token === "" ? {} : { authorization: `Bearer ${token}` };

// A connection GitHub's CDN never answered (fetch throws) or a 5xx/429 is the network's moment, not the pin's fault. A
// CDN out of connections (503) outlasted fifty seconds of asking, so allow two minutes; jitter keeps the jobs sharing a
// runner from asking again in lockstep. A 404 or 403 is an answer and fails at once, and the last failure is the one thrown.
const RETRY_PAUSES_MS = [1_000, 4_000, 15_000, 30_000, 60_000];
const transientStatus = (status) => status === 429 || status >= 500;
const pauseBeforeRetry = async (attempt) => {
    const pause = RETRY_PAUSES_MS[attempt];
    await new Promise((resolve) => setTimeout(resolve, pause + Math.floor(Math.random() * Math.min(pause, 5_000))));
};

const fetchText = async (url) => {
    for (let attempt = 0; ; attempt += 1) {
        const retry = attempt < RETRY_PAUSES_MS.length;
        let response;
        try {
            response = await fetch(url, { headers });
        } catch (error) {
            if (!retry) {
                throw error;
            }
            console.warn(`${url}: ${error.cause?.code ?? error.message}, asking again`);
            await pauseBeforeRetry(attempt);
            continue;
        }
        if (response.ok) {
            return response.text();
        }
        if (!retry || !transientStatus(response.status)) {
            throw new Error(`${url}: ${response.status} ${response.statusText}`);
        }
        console.warn(`${url}: ${response.status} ${response.statusText}, asking again`);
        await pauseBeforeRetry(attempt);
    }
};

// One source per pin: a local checkout, or GitHub at the exact commit.
const sourceFor = (id, pin) => {
    const name = id.slice(id.indexOf(".") + 1);
    if (local !== undefined) {
        const root = join(local, name);
        return {
            label: root,
            read: async (path) => readFileSync(join(root, path), "utf8"),
        };
    }
    if (!SHA.test(pin.sha)) {
        return undefined;
    }
    const raw = `https://raw.githubusercontent.com/${pin.repo}/${pin.sha}`;
    return {
        label: `${pin.repo}@${pin.sha.slice(0, 12)}`,
        read: (path) => fetchText(`${raw}/${path}`),
    };
};

for (const [id, pin] of Object.entries(pins)) {
    const source = sourceFor(id, pin);
    const out = join(vendor, "extensions", id);
    if (source === undefined) {
        // Not installed in this recording rather than a failed build: a pin is written the moment the listing exists.
        console.warn(`${id}: pin "${pin.sha}" is not a commit sha, so this extension is left out of the demo until it is published and pinned`);
        rmSync(out, { recursive: true, force: true });
        continue;
    }
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "intentic-extension.json"), await source.read("intentic-extension.json"));
    writeFileSync(join(out, "extension.js"), await source.read("dist/extension.js"));
    console.log(`${id}: manifest and bundle from ${source.label}`);
}
