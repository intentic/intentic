// SPEEDOMETER, the browser makers' common test of how fast web applications answer (github.com/WebKit/Speedometer, BSD). It
// is fetched where it is run and is no part of this repository: one commit of its release 3.1, known by its files.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { Browser } from "./browser.ts";
import { geometricMean, middle } from "./stats.ts";

const COMMIT = "1386415be8fef2f6b6bbdbe1828872471c5d802a";
/** Of the files and not of the archive, which GitHub packs anew for whoever asks and may pack another way one day. */
const FILES = "c0fc25a187d4ae55a65cab784aad430a55eb47a7b17cce23848958552df0e128";

const hashOf = (folder: string): string => {
    const names = readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((one) => !one.isDirectory())
        .map(({ parentPath, name }) => join(parentPath, name).slice(folder.length + 1))
        .toSorted();
    const all = createHash("sha256");
    for (const name of names) {
        all.update(
            `${createHash("sha256")
                .update(readFileSync(join(folder, name)))
                .digest("hex")}  ${name}\n`,
        );
    }
    return all.digest("hex");
};

/** The folder Speedometer is in, fetched if `cache` does not have it. */
export const fetchSuite = async (
    cache = join(process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"), "intentic-browser-speed"),
): Promise<string> => {
    const folder = join(cache, `speedometer-${COMMIT}`);
    if (existsSync(folder) && hashOf(folder) === FILES) {
        return folder;
    }
    mkdirSync(cache, { recursive: true });
    const fresh = mkdtempSync(join(cache, "fetching-"));
    try {
        const response = await fetch(`https://codeload.github.com/WebKit/Speedometer/tar.gz/${COMMIT}`, { signal: AbortSignal.timeout(120_000) });
        if (!response.ok) {
            throw new Error(`GitHub answered ${response.status} for Speedometer`);
        }
        writeFileSync(join(fresh, "packed"), Buffer.from(await response.arrayBuffer()));
        mkdirSync(join(fresh, "files"));
        execFileSync("tar", ["-xzf", join(fresh, "packed"), "-C", join(fresh, "files"), "--strip-components=1"]);
        const came = hashOf(join(fresh, "files"));
        if (came !== FILES) {
            throw new Error(`Speedometer ${COMMIT} came with other files than it has (${came})`);
        }
        rmSync(folder, { recursive: true, force: true });
        renameSync(join(fresh, "files"), folder);
        return folder;
    } finally {
        rmSync(fresh, { recursive: true, force: true });
    }
};

/** Its own page runs it, as for a person who presses "Start", and hands over what it measured in place of drawing its gauge. */
const RUN = `new Promise((done, failed) => {
    const client = globalThis.benchmarkClient;
    client.didFinishLastIteration = () => done(client._measuredValuesList.map(({ tests }) => Object.values(tests).map(({ total }) => total)));
    client.handleError = failed;
    client.start();
})`;
const ITERATIONS = 5;
const RUN_MS = 6 * 60_000;

/** Speedometer's score of `times`, the milliseconds of each application in each time through: by its own formula, on the middle of an application's times. */
export const score = (times: readonly (readonly number[])[]): number =>
    1000 / geometricMean((times[0] ?? []).map((_, application) => middle(times.map((all) => all[application] ?? Number.NaN))));

/** One run of the suite served at `port`, `settles` milliseconds after its page is there: its score. */
export const runSuite = async (browser: Browser, port: number, settles: number): Promise<number> => {
    await browser.go(1, `http://127.0.0.1:${port}/?iterationCount=${ITERATIONS}`);
    await pause(settles);
    return score((await browser.run(1, RUN, RUN_MS)) as number[][]);
};
