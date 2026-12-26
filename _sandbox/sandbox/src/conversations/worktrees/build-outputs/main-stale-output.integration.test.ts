import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mainStaleOutputRelief, STALE_PROFILE_MS } from "./main-stale-output.js";

let base: string;
let work: string;
let history: string;
const NOW = Date.now();
const OLD = STALE_PROFILE_MS + 60_000;

const put = (path: string, ageMs = OLD, readAgeMs = ageMs): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x");
    utimesSync(path, (NOW - readAgeMs) / 1000, (NOW - ageMs) / 1000);
};

const target = (...path: string[]): string => join(work, "integra/target", ...path);

beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "main-stale-output-"));
    work = join(base, "work");
    history = join(base, "history");
    mkdirSync(history, { recursive: true });
    mkdirSync(join(work, "integra"), { recursive: true });
    execFileSync("git", ["-C", work, "init", "-q"]);
    execFileSync("git", ["-C", join(work, "integra"), "init", "-q"]);
    writeFileSync(join(work, "integra/.gitignore"), "target/\n");
    writeFileSync(join(work, "integra/Cargo.toml"), "[package]\n");
    // Built six weeks ago and never since.
    put(target("release/.cargo-lock"));
    put(target("release/.fingerprint/bevy-0123456789abcdef/invoked.timestamp"));
    put(target("release/deps/libbevy-0123456789abcdef.rlib"));
    // Compiled long ago, found fresh by a build today.
    put(target("debug/.cargo-lock"));
    put(target("debug/.fingerprint/bevy-0123456789abcdef/lib-bevy"), OLD, 60_000);
    put(target("debug/deps/libbevy-0123456789abcdef.rlib"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const relief = (over: Partial<Parameters<typeof mainStaleOutputRelief>[0]> = {}) =>
    mainStaleOutputRelief({ workspaceRoot: work, historyRoot: history, now: () => NOW, programs: async () => [], ...over });

const short = async (): Promise<boolean> => false;

test("a profile nobody built, read or ran for a week goes whole; one a build found fresh keeps everything", async () => {
    expect(await relief().free(short)).toBe(1);
    expect(existsSync(target("release"))).toBe(false);
    expect(existsSync(target("debug/deps/libbevy-0123456789abcdef.rlib"))).toBe(true);
});

test("a cross build's profile is judged by itself, and cargo 1.100's layout by its own fingerprints", async () => {
    put(target("wasm32-unknown-unknown/debug/.cargo-lock"));
    put(target("wasm32-unknown-unknown/debug/build/bevy/0123456789abcdef/fingerprint/invoked.timestamp"));
    put(target("wasm32-unknown-unknown/fast/.cargo-lock"));
    put(target("wasm32-unknown-unknown/fast/build/bevy/0123456789abcdef/fingerprint/invoked.timestamp"), 60_000);
    expect(await relief().free(short)).toBe(2);
    expect(existsSync(target("wasm32-unknown-unknown/debug"))).toBe(false);
    expect(existsSync(target("wasm32-unknown-unknown/fast/.cargo-lock"))).toBe(true);
});

test("a built program someone ran this week, or runs now, keeps its profile", async () => {
    put(target("release/integra"), OLD, 60_000);
    expect(await relief().free(short)).toBe(0);
    put(target("release/integra"));
    expect(await relief({ programs: async () => [{ argv: [target("release/integra")] }] }).free(short)).toBe(0);
    expect(existsSync(target("release/integra"))).toBe(true);
});

test("nothing goes while a build runs, once the disk has room, or from a folder git tracks", async () => {
    expect(await relief({ programs: async () => [{ argv: ["cargo", "build"] }] }).free(short)).toBeUndefined();
    expect(await relief().free(async () => true)).toBe(0);
    writeFileSync(join(work, "integra/.gitignore"), "");
    expect(await relief().free(short)).toBe(0);
    expect(existsSync(target("release"))).toBe(true);
});

test("a pass that found nothing is believed for an hour, so a disk that stays short is not searched every minute", async () => {
    let now = NOW;
    const watched = relief({ now: () => now });
    expect(await watched.free(short)).toBe(1);
    expect(await watched.free(short)).toBe(0);
    put(target("release/.cargo-lock"));
    now += 60_000;
    expect(await watched.free(short)).toBe(0);
    now += 60 * 60_000;
    expect(await watched.free(short)).toBe(1);
});
