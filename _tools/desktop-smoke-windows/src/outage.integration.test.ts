import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BROWSER_ARGS_SOURCE, browserArgsOf, isNavigation, offlineStatus, type OutageStub, pageAt, pageTargets, startOutageStub } from "./outage.js";

// The outage tier's pure half and its stub, which run anywhere; the tier itself (tier-outage.ts) needs the installed app
// on Windows.

test(`the app's own WebView2 arguments are read from the source the build is made from`, async () => {
    const args = browserArgsOf(await readFile(join(resolve(import.meta.dir, `..`, `..`, `..`), BROWSER_ARGS_SOURCE), `utf8`));
    // What the face's loopback calls need, and what a scenario would silently lose if the tier passed only its own.
    expect(args).toMatch(/^--disable-features=\S*LocalNetworkAccessChecks/);
    expect(args).toContain(` --autoplay-policy=no-user-gesture-required`);
    expect(args).not.toContain(`//`);
});

test(`a concat! of literals with comments between them is joined, and a file without it reads as nothing`, () => {
    const source = [
        `pub(super) const BROWSER_ARGS: &str = concat!(`,
        `    "--disable-features=",`,
        `    "a,", // why a`,
        `    // why b, with "quotes" in it (and a call(); that ends nothing)`,
        `    "b --url=https://x.test/y"`,
        `);`,
    ].join(`\n`);
    expect(browserArgsOf(source)).toBe(`--disable-features=a,b --url=https://x.test/y`);
    expect(browserArgsOf(`const OTHER: &str = "x";`)).toBeUndefined();
});

test.each([
    [`GET`, `/`, `text/html,*/*;q=0.8`, true],
    [`GET`, `/`, `*/*`, false],
    [`HEAD`, `/`, `text/html`, false],
    [`GET`, `/__report?desktop=true`, `text/html`, false],
    [`GET`, `/favicon.ico`, `text/html`, false],
])(`%s %s accepting %s is a load of the workspace: %p`, (method, path, accept, load) => {
    expect(isNavigation({ method, path, accept })).toBe(load);
});

test(`the DevTools listing says which page the webview holds: the offline one with its status, or one at an origin and path`, () => {
    const showing = (url: string) => pageTargets(JSON.stringify([{ type: `service_worker`, url: `https://x/sw.js` }, { type: `page`, url }, { type: `page` }]));
    expect(offlineStatus(showing(`http://tauri.localhost/offline.html?to=x&status=http-530`))).toBe(`http-530`);
    const editor = showing(`http://127.0.0.1:5/platform-unavailable?returnTo=%2F`);
    expect(offlineStatus(editor)).toBeUndefined();
    expect([undefined, `/platform-unavailable`, `/`].map((path) => pageAt(editor, `http://127.0.0.1:5`, path))).toEqual([true, true, false]);
    expect(pageAt(editor, `http://127.0.0.1:6`)).toBe(false);
    expect(pageAt(showing(`not a url`), `http://127.0.0.1:5`)).toBe(false);
});

describe(`the stub that plays the workspace's address`, () => {
    let stub: OutageStub;
    let dist: string;
    beforeEach(async () => {
        dist = await mkdtemp(join(tmpdir(), `outage-dist-`));
        stub = await startOutageStub({ kind: `error`, status: 530 });
    });
    afterEach(async () => {
        await stub.close();
        await rm(dist, { recursive: true, force: true });
    });

    test(`answers the error until told otherwise, counting loads apart from checks and reports`, async () => {
        const load = () => fetch(stub.origin, { headers: { accept: `text/html` } });
        expect((await load()).status).toBe(530);
        await fetch(stub.origin, { method: `HEAD` });
        stub.setMode({ kind: `ready` });
        expect((await load()).status).toBe(200);
        await fetch(`${stub.origin}/__report?desktop=true&machineFace=false`, { headers: { accept: `text/html` } });
        expect([stub.navigations(), stub.requests().length, stub.reports()]).toEqual([2, 4, [{ desktop: true, machineFace: false }]]);
    });

    test(`serves an editor build with its routes falling back to index.html and the API pointed nowhere`, async () => {
        await mkdir(join(dist, `js`));
        await writeFile(join(dist, `index.html`), `editor`);
        await writeFile(join(dist, `js`, `env.js`), `{ url: "$API_URL", posthog: "$POSTHOG_KEY" }`);
        stub.setMode({ kind: `editor`, dist, apiUrl: `https://api.e2e.test` });
        // Only the API: analytics stays the literal the deployment leaves off.
        expect(await (await fetch(`${stub.origin}/js/env.js`)).text()).toBe(`{ url: "https://api.e2e.test", posthog: "$POSTHOG_KEY" }`);
        // Nothing outside the build is served, however the path is spelled.
        for (const path of [`/platform-unavailable?returnTo=%2F`, `/..%2F..%2F..%2Fetc%2Fhosts.txt`]) {
            expect(await (await fetch(`${stub.origin}${path}`)).text()).toBe(`editor`);
        }
    });
});
