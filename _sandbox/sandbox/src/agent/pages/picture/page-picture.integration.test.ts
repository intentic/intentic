import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { requires } from "@intentic/testing/requires";
import { unstubbed } from "@intentic/testing";
import type { PageAppearance } from "@intentic/sandbox-contract/text/pages";
import sharp from "sharp";
import type { AppEnv } from "../../../app-env.js";
import { type Actor, personActor, toolActor } from "../../../auth/actor.js";
import { serveRawRoutes } from "../../../http/raw-route-server.js";
import { pagePicture, type PagePictureSize } from "./page-picture.js";
import { pagePictureRawRoutes, type PagePictureRoutesDeps } from "./page-picture.routes.js";

// A web page file as the picture a chat shows it by: its first screen, drawn from the file and what lies beside it, kept
// until one of them changes, and nothing at all for a page with nothing on it.
const executable = await import("playwright").then(
    ({ chromium }) => chromium.executablePath(),
    () => "",
);
const chromium = requires(existsSync(executable), "Playwright's Chromium", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

// Each test launches or reuses a real Chromium, whose cold start alone takes tens of seconds on a loaded machine.
const BROWSER_MS = 60_000;

let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "page-picture-"));
    mkdirSync(join(root, "site"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (path: string, text: string): void => writeFileSync(join(root, path), text);
const drawn = (path: string, size: PagePictureSize = "strip", appearance: PageAppearance = "dark") =>
    pagePicture({ root, target: join(root, path), roots: [root], appearance }, size);

// The colour at a point of the picture, each channel to the nearest sixteenth: WebP moves a flat colour by a step or two.
const colourAt = async (bytes: Uint8Array | undefined, x: number, y: number): Promise<number[]> => {
    const { data } = await sharp(bytes).removeAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    return [...data].map((channel) => Math.round(channel / 16));
};
const RED = [16, 0, 0];
const BLUE = [0, 0, 16];

describe.skipIf(!chromium.runs)(chromium.title("pagePicture"), () => {
    it("draws the page's first screen with the stylesheet beside it, and again only once either has changed", async () => {
        write("site/index.html", `<link rel="stylesheet" href="look.css"><main>hello</main><div style="height:4000px"></div>`);
        // Not there yet: the page is drawn without it, and drawn again the moment it is.
        const plain = await drawn("site/index.html");
        write("site/look.css", `body{margin:0;background:#f00}`);
        const red = await drawn("site/index.html");
        expect(await colourAt(red?.bytes, 400, 250)).toEqual(RED);
        expect(red?.etag).not.toBe(plain?.etag);
        expect((await drawn("site/index.html"))?.etag).toBe(red?.etag);
        write("site/look.css", `body{margin:0;background:#00f /* a change of length */}`);
        const large = await drawn("site/index.html", "large");
        expect(await colourAt(large?.bytes, 900, 500)).toEqual(BLUE);
        const sizes = [await sharp(red?.bytes).metadata(), await sharp(large?.bytes).metadata()].map(({ width, height }) => [width, height]);
        expect(sizes).toEqual([[480, 300], [1024, 640]]);
    }, BROWSER_MS);

    it("wears the look asked for where a page is written in the chat's colours, and keeps its own where it has them", async () => {
        write("themed.html", `<div style="height:200px;background:var(--card)">card</div>`);
        const [dark, light] = [await drawn("themed.html", "strip", "dark"), await drawn("themed.html", "strip", "light")];
        const [ground, paper] = [await colourAt(dark?.bytes, 470, 290), await colourAt(light?.bytes, 470, 290)];
        expect(ground[0]).toBeLessThan(3);
        expect(paper[0]).toBeGreaterThan(13);
        write("own.html", `<style>:root{--card:#f00}body{margin:0}</style><div style="height:400px;background:var(--card)"></div><p>under</p>`);
        expect(await colourAt((await drawn("own.html"))?.bytes, 240, 100)).toEqual(RED);
    }, BROWSER_MS);

    it("draws what a page's scripts put there, and nothing for a page left empty or out of reach", async () => {
        write("app.html", `<div id="root"></div><script>setTimeout(()=>{document.getElementById("root").textContent="drawn late"},300)</script>`);
        write("shell.html", `<div id="root"></div><script type="module" src="https://example.com/main.js"></script>`);
        expect((await drawn("app.html"))?.bytes.byteLength).toBeGreaterThan(0);
        expect(await drawn("shell.html")).toBeUndefined();
        expect(await drawn("gone.html")).toBeUndefined();
    }, BROWSER_MS);
});

describe("GET /pages/picture", () => {
    const get = (query: string, headers: Record<string, string> = {}, actor: Actor = toolActor("loopback")) =>
        serveRawRoutes(
            new Hono<AppEnv>().use("*", (c, next) => {
                c.set("actor", actor);
                return next();
            }),
            pagePictureRawRoutes(
                unstubbed<PagePictureRoutesDeps>("page picture", {
                    workspace: unstubbed<PagePictureRoutesDeps["workspace"]>("workspace", { root }),
                    workspaceScope: unstubbed<PagePictureRoutesDeps["workspaceScope"]>("workspace scope", { main: root }),
                }),
            ),
        ).request(`/pages/picture?${query}`, { headers });

    it("tells somebody kept to some folders there is none, even inside them", async () => {
        write("site/index.html", "<main>hello</main>");
        const kept = personActor({ email: "sam@example.com", tier: "collaborator", areas: ["site/"], methods: ["google"] });
        expect((await get("path=site/index.html", {}, kept)).status).toBe(404);
    });

    it("refuses what is not a page's picture to ask for, and a path out of the workspace", async () => {
        write("notes.md", "# hi");
        const statuses = await Promise.all(
            ["size=strip", "path=site/index.html&size=poster", "path=site/index.html&appearance=sepia", "path=notes.md", "path=../../etc/passwd.html"].map(
                async (query) => (await get(query)).status,
            ),
        );
        expect(statuses.slice(0, 4)).toEqual([400, 400, 400, 415]);
        expect(statuses[4]).toBeGreaterThanOrEqual(400);
    });

    it.skipIf(!chromium.runs)(chromium.title("answers WebP, and 304 to a reader holding it"), async () => {
        write("page.html", `<h1>Hello</h1>`);
        const first = await get("path=page.html&appearance=light");
        expect([first.status, first.headers.get("content-type")]).toEqual([200, "image/webp"]);
        expect((await get("path=page.html&appearance=light", { "if-none-match": first.headers.get("etag") ?? "" })).status).toBe(304);
    }, BROWSER_MS);
});
