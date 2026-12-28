import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { type FetchDecoder, readyProtectedVideo } from "./protected-video.js";

// How one copy of the decoder serves every profile of a sandbox. That a real browser fetches it and plays with it is
// sandbox-chromium.integration.test.ts's.

let root: string;
let browser: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "protected-video-"));
    mkdirSync(join(root, "browser"));
    browser = join(root, "browser", "chrome");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const copies = (): string => join(root, ".intentic/local/browser/.widevine");
const profile = (name: string): string => join(root, ".intentic/local/browser", name);
const toldTo = (name: string): unknown => JSON.parse(readFileSync(join(profile(name), "WidevineCdm/latest-component-updated-widevine-cdm"), "utf8"));

// Google's answer: a folder of this version, where the browser that fetched it put it.
const googleHas = (version: string) => {
    const asked: string[] = [];
    const fetcher: FetchDecoder = (dir) => {
        asked.push(version);
        const fetched = join(dir, "WidevineCdm", version);
        mkdirSync(fetched, { recursive: true });
        writeFileSync(join(fetched, "manifest.json"), version);
        return Promise.resolve(fetched);
    };
    return { asked, fetcher };
};

test("the sandbox's first browser fetches one copy, and every profile is told of it", async () => {
    const { asked, fetcher } = googleHas("4.10.9.0");
    await Promise.all(["one", "two"].map((name) => readyProtectedVideo(root, profile(name), browser, { fetcher })));
    await readyProtectedVideo(root, profile("three"), browser, { fetcher });
    expect(asked).toHaveLength(1);
    expect(readdirSync(copies())).toEqual(["4.10.9.0"]);
    for (const name of ["one", "two", "three"]) {
        expect(toldTo(name)).toEqual({ Path: join(copies(), "4.10.9.0") });
    }
});

test("a copy a month old is used while a newer one is fetched, which then takes its place", async () => {
    await readyProtectedVideo(root, profile("one"), browser, googleHas("4.10.9.0"));
    const newer = googleHas("4.10.10.0");
    await readyProtectedVideo(root, profile("one"), browser, newer);
    expect(newer.asked).toEqual([]);

    const old = new Date(Date.now() - 31 * 24 * 3_600_000);
    utimesSync(join(copies(), "4.10.9.0"), old, old);
    await readyProtectedVideo(root, profile("one"), browser, newer);
    expect(toldTo("one")).toEqual({ Path: join(copies(), "4.10.9.0") });
    await waitFor(() => expect(readdirSync(copies())).toEqual(["4.10.10.0"]));
    await readyProtectedVideo(root, profile("one"), browser, newer);
    expect(toldTo("one")).toEqual({ Path: join(copies(), "4.10.10.0") });
    expect(newer.asked).toHaveLength(1);
});

test("a browser with the decoder inside is left alone", async () => {
    mkdirSync(join(root, "browser", "WidevineCdm"));
    const { asked, fetcher } = googleHas("4.10.9.0");
    await readyProtectedVideo(root, profile("one"), browser, { fetcher });
    expect(asked).toEqual([]);
    expect(existsSync(profile("one"))).toBe(false);
});

// Last: after a failure no other fetch is tried for an hour, in this process.
test("a fetch that fails is said once, leaves nothing behind and keeps no browser from opening", async () => {
    const said: unknown[] = [];
    const fetcher: FetchDecoder = () => Promise.reject(new Error("no network"));
    const options = { fetcher, warn: (fields: Record<string, unknown>) => void said.push(fields) };
    await readyProtectedVideo(root, profile("one"), browser, options);
    await readyProtectedVideo(root, profile("one"), browser, options);
    expect(said).toEqual([{ error: "no network" }]);
    expect(readdirSync(copies())).toEqual([]);
    expect(existsSync(profile("one"))).toBe(false);
});
