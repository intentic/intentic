import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { browserOutputDir } from "../../cast/browser-artifacts.js";
import { displayOf, releaseDisplay } from "../../cast/display.js";
import { type BrowserRouter, createBrowserRouter } from "../browser-router.js";
import { ANONYMOUS_BROWSER_SERVER, browserToolSchemas, prepareBrowserOwner } from "../browser-tools.js";

// The credential-free browser acting on what a screenshot shows, end to end through the real @playwright/mcp backend:
// the coordinate tools are listed, a point read off a screenshot is where a click lands on a canvas (at a pixel ratio
// of 2 as at 1), and a numbered screenshot's legend names refs and centres that click the elements they say, inside an
// iframe too, without the page's DOM being touched. Needs Chromium and Xvfb; skipped without them.

const VISION_TOOLS = ["browser_mouse_click_xy", "browser_mouse_move_xy", "browser_mouse_drag_xy", "browser_mouse_down", "browser_mouse_up", "browser_mouse_wheel"];

// A canvas at 50,80 with a red square drawn at 90..110 × 50..70 of it: its centre is page pixel 150,140.
const CANVAS_PAGE = `<!doctype html><title>canvas</title>
<style>body{margin:0} canvas{position:absolute;left:50px;top:80px}</style>
<canvas id=c width=400 height=300></canvas>
<script>
const c = document.getElementById("c"); const g = c.getContext("2d");
g.fillStyle = "#eeeeee"; g.fillRect(0, 0, 400, 300);
g.fillStyle = "#ff0000"; g.fillRect(90, 50, 20, 20);
window.hits = [];
c.addEventListener("click", (e) => { const r = c.getBoundingClientRect(); window.hits.push([Math.round(e.clientX - r.left), Math.round(e.clientY - r.top)]); });
</script>`;

// Controls that say they were used in the title; one inside a bordered iframe, and one scrolled far out of view.
const FORM_PAGE = `<!doctype html><title>form</title>
<style>body{margin:0;font:16px sans-serif} p{margin:12px} .far{margin-top:3000px}</style>
<p><a href="#home" onclick="document.title='home';return false">Home</a> <a href="#about" onclick="document.title='about';return false">About</a></p>
<p><input placeholder="Your name"> <button onclick="document.title='saved'">Save</button> <button onclick="document.title='cancelled'">Cancel</button></p>
<div style="cursor:pointer;width:120px;height:40px;margin:12px;background:#ddd" onclick="document.title='tile'">Tile</div>
<iframe srcdoc="<button style='margin:10px' onclick=&quot;parent.document.title='inner'&quot;>Inner</button>" style="width:240px;height:80px;border:6px solid #888;margin-left:200px"></iframe>
<div class=far><button onclick="document.title='far'">Far below</button></div>`;

const BlockSchema = z.looseObject({ type: z.string(), text: z.string().optional(), data: z.string().optional() });
const ResultSchema = z.object({ content: z.array(BlockSchema), isError: z.boolean().optional() });
const ToolListSchema = z.object({ tools: z.array(z.looseObject({ name: z.string(), description: z.string().optional(), inputSchema: z.looseObject({ properties: z.record(z.string(), z.unknown()) }) })) });

const textOf = (answer: RpcMessage | undefined): string =>
    ResultSchema.parse(answer?.result)
        .content.map((block) => block.text ?? `[${block.type}]`)
        .join("\n");
const imageOf = (answer: RpcMessage | undefined): Buffer => {
    const image = ResultSchema.parse(answer?.result).content.find((block) => block.type === "image");
    return Buffer.from(image?.data ?? "", "base64");
};

// The centre of the pure-red pixels of a picture, in its own pixels.
const redCentre = async (png: Buffer): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }> => {
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let at = 0; at < data.length; at += 3) {
        if ((data[at] ?? 0) > 200 && (data[at + 1] ?? 255) < 40 && (data[at + 2] ?? 255) < 40) {
            const pixel = at / 3;
            sumX += pixel % info.width;
            sumY += Math.floor(pixel / info.width);
            count += 1;
        }
    }
    return { x: Math.round(sumX / count), y: Math.round(sumY / count), width: info.width, height: info.height };
};

interface LegendLine {
    readonly role: string;
    readonly name: string;
    readonly ref: string;
    readonly x: number;
    readonly y: number;
}

const LEGEND_LINE = /^\[(?<number>\d+)\] (?<role>\S+)(?: (?<name>"(?:[^"\\]|\\.)*"))? ref=(?<ref>\S+) @(?<x>\d+),(?<y>\d+)/u;

const legendOf = (text: string): LegendLine[] =>
    text.split("\n").flatMap((line) => {
        const found = LEGEND_LINE.exec(line)?.groups;
        return found === undefined
            ? []
            : [{ role: found["role"] ?? "", name: found["name"] === undefined ? "" : String(JSON.parse(found["name"])), ref: found["ref"] ?? "", x: Number(found["x"]), y: Number(found["y"]) }];
    });

let server: Server | undefined;
let router: BrowserRouter | undefined;
let base = "";
let root = "";
let id = 0;

const handle = (message: Omit<RpcMessage, "jsonrpc" | "id">): Promise<RpcMessage | undefined> => {
    id += 1;
    return router?.handle({ jsonrpc: "2.0", id, ...message }) ?? Promise.resolve(undefined);
};
const call = (name: string, args: Record<string, unknown>): Promise<RpcMessage | undefined> => handle({ method: "tools/call", params: { name, arguments: args } });
const evaluate = async (fn: string): Promise<string> => textOf(await call("browser_evaluate", { function: fn }));

const ready = async (): Promise<boolean> => {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath()) && existsSync("/usr/bin/Xvfb");
};

beforeAll(async () => {
    if (!(await ready())) {
        return;
    }
    server = createServer((request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(request.url === "/canvas" ? CANVAS_PAGE : FORM_PAGE);
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    base = `http://localhost:${z.object({ port: z.number() }).parse(server.address()).port}`;
    root = mkdtempSync(join(tmpdir(), "browser-vision-"));
    router = createBrowserRouter(
        { accounts: {}, owners: { [ANONYMOUS_BROWSER_SERVER]: { port: 0 } }, soleOwner: ANONYMOUS_BROWSER_SERVER, backendEnv: {} },
        { toolSchemas: browserToolSchemas, prepare: (owner) => prepareBrowserOwner([], root, owner, 0), outputDir: browserOutputDir(root) },
    );
    await handle({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
});

// The display is released once the backend's process has gone, which is after close() returns: waited for, so this
// process does not end before the release it deferred, leaving an X server behind. An adopted display (another
// process's `web`) is only forgotten, never stopped (display.ts releaseDisplay).
afterAll(async () => {
    router?.close();
    server?.close();
    releaseDisplay(ANONYMOUS_BROWSER_SERVER);
    await waitFor(
        () => {
            if (displayOf(ANONYMOUS_BROWSER_SERVER) !== undefined) {
                throw new Error("the web display is still held: its backend has not exited");
            }
        },
        { timeout: 5_000 },
    );
});

test("the web browser lists the coordinate tools, and a screenshot that says it can be acted on and numbered", async () => {
    if (router === undefined) {
        return;
    }
    const { tools } = ToolListSchema.parse((await handle({ method: "tools/list" }))?.result);
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(VISION_TOOLS));
    const screenshot = tools.find((tool) => tool.name === "browser_take_screenshot");
    expect(screenshot?.description).not.toContain("can't perform actions");
    expect(screenshot?.description).toContain("browser_mouse_click_xy");
    expect(screenshot?.inputSchema.properties["annotate"]).toMatchObject({ type: "boolean" });
});

test("a point read off a screenshot is where a click lands on a canvas, at a pixel ratio of 2 as at 1", async () => {
    if (router === undefined) {
        return;
    }
    expect(textOf(await call("browser_navigate", { url: `${base}/canvas` }))).toContain("canvas");
    for (const ratio of [1, 2]) {
        if (ratio !== 1) {
            // What a signed-in browser on a scaled screen runs at (media/screen-fit.ts): device pixels per CSS pixel.
            await call("browser_run_code_unsafe", {
                code: `async (page) => { const cdp = await page.context().newCDPSession(page); await cdp.send("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: ${ratio}, mobile: false }); }`,
            });
        }
        expect(await evaluate("() => window.devicePixelRatio")).toContain(String(ratio));
        const viewport = z
            .tuple([z.number(), z.number()])
            .parse(JSON.parse(/\[[\s\d,]+\]/u.exec(await evaluate("() => [innerWidth, innerHeight]"))?.[0] ?? "[]"));
        const shot = await redCentre(imageOf(await call("browser_take_screenshot", {})));
        // The picture is the viewport in CSS pixels whatever the ratio, and the square is where the page drew it.
        expect([shot.width, shot.height]).toEqual(viewport);
        expect([shot.x, shot.y]).toEqual([150, 140]);
        await evaluate("() => { window.hits = []; }");
        expect(textOf(await call("browser_mouse_click_xy", { x: shot.x, y: shot.y }))).not.toContain("Error");
        expect(await evaluate("() => window.hits")).toMatch(/\[\s*\[\s*100,\s*60\s*\]\s*\]/u);
    }
    // A software-rendered Chromium starts in seconds and each screenshot waits on a SwiftShader frame (browser-tools.ts
    // ACTION_TIMEOUT_MS): bun's 5 s default ends this mid-call.
}, 120_000);

test("a numbered screenshot's legend names refs and centres that click what they say, in an iframe too, and leaves the page alone", async () => {
    if (router === undefined) {
        return;
    }
    await call("browser_navigate", { url: `${base}/form` });
    const elements = "() => document.querySelectorAll('*').length";
    const before = await evaluate(elements);
    const answer = await call("browser_take_screenshot", { annotate: true });
    const text = textOf(answer);
    const legend = legendOf(text);
    const named = (role: string, name: string): LegendLine => {
        const line = legend.find((entry) => entry.role === role && entry.name === name);
        if (line === undefined) {
            throw new Error(`no ${role} "${name}" in the legend:\n${text}`);
        }
        return line;
    };
    expect(legend.map((line) => `${line.role} ${line.name}`)).toEqual(["link Home", "link About", "textbox Your name", "button Save", "button Cancel", "generic Tile", "button Inner"]);
    expect(text).not.toContain("Far below");
    expect(await evaluate(elements)).toBe(before);

    // The picture carries the labels, and the file the answer links to is that picture, not the plain one.
    const picture = imageOf(answer);
    const linked = /\]\((?<file>[^)]+\.png)\)/u.exec(text)?.groups?.["file"] ?? "";
    const written = readdirSync(browserOutputDir(root)).map((name) => join(browserOutputDir(root), name));
    expect(written.some((file) => file.endsWith(linked.split("/").at(-1) ?? "-") && readFileSync(file).equals(picture))).toBe(true);

    for (const [line, title] of [
        [named("button", "Save"), "saved"],
        [named("button", "Inner"), "inner"],
    ] as const) {
        await evaluate("() => { document.title = 'form'; }");
        expect(textOf(await call("browser_click", { target: line.ref, element: line.name }))).not.toContain("Error");
        expect(await evaluate("() => document.title")).toContain(title);
    }
    // The centres are the page's CSS pixels: the iframe's 6px border is in the inner button's, measured in the page
    // (200 margin + 6 border + 8 body margin + 10 button margin + half its 46px width), not left out as the snapshot's
    // own offsets would.
    expect(named("button", "Inner").x).toBe(247);
    for (const [line, title] of [
        [named("generic", "Tile"), "tile"],
        [named("button", "Inner"), "inner"],
    ] as const) {
        await evaluate("() => { document.title = 'form'; }");
        await call("browser_mouse_click_xy", { x: line.x, y: line.y });
        expect(await evaluate("() => document.title")).toContain(title);
    }
    // A software-rendered Chromium starts in seconds and each screenshot waits on a SwiftShader frame (browser-tools.ts
    // ACTION_TIMEOUT_MS): bun's 5 s default ends this mid-call.
}, 120_000);

test("annotate refuses a full-page or element shot, writes a named shot under its name alone, and annotate: false says the size", async () => {
    if (router === undefined) {
        return;
    }
    await call("browser_navigate", { url: `${base}/form` });
    const full = await call("browser_take_screenshot", { annotate: true, fullPage: true });
    expect(ResultSchema.parse(full?.result).isError).toBe(true);
    expect(textOf(full)).toContain("without fullPage");

    const outputDir = browserOutputDir(root);
    const before = new Set(readdirSync(outputDir));
    const named = await call("browser_take_screenshot", { annotate: true, filename: "numbered.png" });
    expect(textOf(named)).toContain("### Labels");
    expect(readdirSync(outputDir).filter((name) => !before.has(name))).toEqual(["numbered.png"]);
    expect(readFileSync(join(outputDir, "numbered.png")).equals(imageOf(named))).toBe(true);

    const plain = await call("browser_take_screenshot", { annotate: false });
    expect(textOf(plain)).not.toContain("### Labels");
    const { width, height } = await sharp(imageOf(plain)).metadata();
    expect(textOf(plain)).toContain(`The picture is ${width}×${height}, the viewport in CSS pixels`);
    // A software-rendered Chromium starts in seconds and each screenshot waits on a SwiftShader frame (browser-tools.ts
    // ACTION_TIMEOUT_MS): bun's 5 s default ends this mid-call.
}, 120_000);

// Smooth scrolling animated a key or wheel scroll for most of a second after the tool answered, so the next read or
// screenshot saw the page mid-way or not yet moved (browser-tools.ts INSTANT_SCROLL_ARG). A key scroll now lands before
// the answer; a wheel scroll, applied off the page's main thread, lands whole on the next frame rather than animating.
test("a key scroll lands before the tool answers, and a wheel scroll whole on the next frame", async () => {
    if (router === undefined) {
        return;
    }
    await call("browser_navigate", { url: `${base}/form` });
    await call("browser_press_key", { key: "End" });
    expect(await evaluate("() => `${scrollY}/${document.documentElement.scrollHeight - innerHeight}`")).toMatch(/### Result\n"([1-9]\d*)\/\1"\n/u);

    await evaluate("() => scrollTo(0, 0)");
    // A wheel scrolls what is under the pointer, which earlier tests left over the iframe: put it over the page itself.
    await call("browser_mouse_move_xy", { x: 1000, y: 20 });
    await call("browser_mouse_wheel", { deltaX: 0, deltaY: 400 });
    expect(await evaluate("async () => { await new Promise((next) => requestAnimationFrame(next)); return scrollY; }")).toMatch(/### Result\n400\n/u);
    // A software-rendered Chromium starts in seconds (see the test above).
}, 120_000);
