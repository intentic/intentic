#!/usr/bin/env node
// Brings the listed first-party extensions the demo runs into vendor/, at the commits vendor/extensions.json pins:
// each one's manifest and built UI bundle (gitignored, fetched before every build).
//
//   node scripts/sync-extensions.mjs                       # from GitHub, at the pinned shas
//   node scripts/sync-extensions.mjs --local ../../../extensions   # from local checkouts, one directory per extension
//
// A pin is the registry's own commit for that extension: the demo runs exactly the bytes an install would.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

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
// CDN out of connections (503) has outlasted two minutes of asking (run 51967253847), so each refusal is first taken to
// github.com over git, and only when that fails too is there a pause; jitter keeps the jobs sharing a runner from asking
// again in lockstep. A 404 or 403 is an answer and fails at once, and the CDN's last failure is the one thrown.
const RETRY_PAUSES_MS = [1_000, 4_000, 15_000, 30_000, 60_000];
const transientStatus = (status) => status === 429 || status >= 500;
const pauseBeforeRetry = async (attempt) => {
    const pause = RETRY_PAUSES_MS[attempt];
    await new Promise((resolve) => setTimeout(resolve, pause + Math.floor(Math.random() * Math.min(pause, 5_000))));
};

// The file at the pinned commit from github.com itself, which the CDN's outages leave standing. Git and not the API: the
// API's anonymous quota is per IP and a build under turbo gets no token. `--git-dir` outranks a GIT_DIR a hook exported.
const GIT_TIMEOUT_MS = 60_000;
const run = promisify(execFile);
const readOverGit = async ({ repo, sha }, path) => {
    const dir = mkdtempSync(join(tmpdir(), "demo-extension-"));
    const git = (...args) =>
        run("git", [`--git-dir=${dir}`, ...args], {
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
            maxBuffer: 64 * 1024 * 1024,
            timeout: GIT_TIMEOUT_MS,
        });
    try {
        await git("init", "--quiet", "--bare");
        await git("fetch", "--quiet", "--depth=1", `https://github.com/${repo}`, sha);
        return (await git("show", `${sha}:${path}`)).stdout;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

const askCdn = async (url) => {
    let response;
    try {
        response = await fetch(url, { headers });
        if (response.ok) {
            return { text: await response.text() };
        }
    } catch (error) {
        return { failure: error, reason: error.cause?.code ?? error.message };
    }
    const reason = `${response.status} ${response.statusText}`;
    const failure = new Error(`${url}: ${reason}`);
    if (!transientStatus(response.status)) {
        throw failure;
    }
    return { failure, reason };
};

const readPinned = async (pin, path) => {
    const url = `https://raw.githubusercontent.com/${pin.repo}/${pin.sha}/${path}`;
    for (let attempt = 0; ; attempt += 1) {
        const { text, failure, reason } = await askCdn(url);
        if (failure === undefined) {
            return text;
        }
        console.warn(`${url}: ${reason}, asking github.com over git`);
        try {
            return await readOverGit(pin, path);
        } catch (error) {
            console.warn(`${pin.repo}@${pin.sha.slice(0, 12)} over git: ${error.stderr?.trim() || error.message}`);
        }
        if (attempt >= RETRY_PAUSES_MS.length) {
            throw failure;
        }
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
    return {
        label: `${pin.repo}@${pin.sha.slice(0, 12)}`,
        read: (path) => readPinned(pin, path),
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
