import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pollUntil } from "@intentic/base/async";
import { requires } from "@intentic/testing/requires";
import { browserCandidates, browser, type Browser, DialogOpenError } from "./index.js";
import { parseActivePort } from "./launch.js";

/* The actions a sandbox's browser tools have, done by this package's own CDP driver in a real Chromium: hover moves the
   browser's own mouse (CSS :hover answers to nothing else), a select fires change, a file chooser a click opens is
   intercepted and answered with files, back waits for the page it goes to, a text wait ends on the page's change, and a
   JavaScript dialog is reported the moment it opens instead of hanging every call behind it. Headless, on a profile of
   its own in a temporary folder, driven through the endpoint it hands `browser()`. */

const chromiumBinary = (): string | undefined => {
    const named = process.env["INTENTIC_TEST_CHROMIUM"];
    if (named !== undefined && existsSync(named)) {
        return named;
    }
    const cache = process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? join(homedir(), ".cache", "ms-playwright");
    const packed = existsSync(cache)
        ? readdirSync(cache)
              .filter((name) => name.startsWith("chromium-"))
              .map((name) => join(cache, name, "chrome-linux64", "chrome"))
              .find((path) => existsSync(path))
        : undefined;
    return packed ?? browserCandidates(process.platform).find((path) => existsSync(path));
};

const binary = chromiumBinary();
const chromium = requires(binary !== undefined, "a Chromium binary (Playwright's, or one installed)", {
    absentOnCi: "no CI job that runs the device packages' suites installs a browser; the sandbox image carries Playwright's",
});

const PAGES = new Map<string, string>(Object.entries({
    "/": `<!doctype html><title>Home</title><a href="/second">Second</a>`,
    "/second": `<!doctype html><title>Second</title><p>The second page</p>`,
    "/hover": `<!doctype html><title>Hover</title><style>#menu .sub{display:none} #menu:hover .sub{display:block}</style>
<div id="menu"><button>Menu</button><div class="sub"><a href="#settings">Settings</a></div></div><p id="said">nothing yet</p>
<script>document.getElementById('menu').addEventListener('mouseenter', function () { document.getElementById('said').textContent = 'entered'; });</script>`,
    "/select": `<!doctype html><title>Select</title><select id="color" aria-label="Color"><option value="r">Red</option><option value="g">Green</option><option value="b" disabled>Blue</option></select>
<select id="sizes" aria-label="Sizes" multiple><option>S</option><option>M</option><option>L</option></select><p id="said">none</p>
<script>document.querySelectorAll('select').forEach(function (s) { s.addEventListener('change', function () { document.getElementById('said').textContent = s.id + '=' + Array.from(s.selectedOptions).map(function (o) { return o.value; }).join(','); }); });</script>`,
    "/upload": `<!doctype html><title>Upload</title><input type="file" id="hidden" multiple style="display:none"><button id="pick">Attach files</button>
<input type="file" id="single" aria-label="Avatar"><p id="said">none</p>
<script>document.getElementById('pick').addEventListener('click', function () { document.getElementById('hidden').click(); });
document.querySelectorAll('input').forEach(function (i) { i.addEventListener('change', function () { document.getElementById('said').textContent = i.id + ':' + Array.from(i.files).map(function (f) { return f.name + '/' + f.size; }).join(','); }); });</script>`,
    "/dialogs": `<!doctype html><title>Dialogs</title><button id="confirm">Delete</button><button id="prompt">Rename</button><p id="said">none</p>
<script>document.getElementById('confirm').addEventListener('click', function () { document.getElementById('said').textContent = confirm('Delete 3 files?') ? 'deleted' : 'kept'; });
document.getElementById('prompt').addEventListener('click', function () { document.getElementById('said').textContent = 'name=' + prompt('New name?', 'untitled'); });</script>`,
    "/later": `<!doctype html><title>Later</title><p id="spin">Loading…</p>
<script>setTimeout(function () { document.getElementById('spin').remove(); var p = document.createElement('p'); p.textContent = 'Report   READY'; document.body.appendChild(p); }, 400);</script>`,
    "/keys": `<!doctype html><title>Keys</title><form id="f"><input id="q" aria-label="Query"></form><p id="said">none</p>
<script>document.getElementById('f').addEventListener('submit', function (e) { e.preventDefault(); document.getElementById('said').textContent = 'sent ' + document.getElementById('q').value; });</script>`,
    "/shell": `<!doctype html><title>Shell</title><style>body{margin:0} button,input{position:absolute;margin:0;box-sizing:border-box;width:80px;height:20px}</style>
<button role="tab" aria-selected="true" style="left:0;top:0">Music <span style="position:absolute;clip-path:inset(50%)">pinned</span></button>
<button aria-expanded="false" title="More" style="left:100px;top:0"></button>
<input aria-label="Address" value="a.example" style="left:200px;top:0"><input type="password" aria-label="PIN" value="4711" style="left:300px;top:0">
<input type="checkbox" checked aria-label="Dark" style="left:400px;top:0"><button disabled style="left:500px;top:0">Back</button>
<button style="left:0;top:100px">Covered</button><div style="position:absolute;left:0;top:90px;width:200px;height:40px;background:#fff"></div>
<button style="left:0;top:9000px">Below</button><div data-agents><button style="left:300px;top:100px">Allow</button></div>`,
}));

// The app's own script (its browser/engine/by_device.rs), which reads the pages that draw Intentic OS's screen.
const SHELL_SCRIPT = new URL("../../../_editor/desktop-app/src-tauri/src/browser/engine/shell.js", import.meta.url);

interface Read {
    readonly elements: readonly Record<string, unknown>[];
}

describe.skipIf(!chromium.runs)(chromium.title("the CDP driver in a real Chromium"), () => {
    let server: Server;
    let base: string;
    let profile: string;
    let child: ChildProcess;
    let web: Browser;

    beforeAll(async () => {
        server = createServer((request, response) => {
            const body = PAGES.get(new URL(request.url ?? "/", "http://localhost").pathname);
            response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
            response.end(body ?? "not found");
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        // SAFETY: a server listening on a TCP port answers its address as an object.
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        profile = await mkdtemp(join(tmpdir(), "intentic-browser-test-"));
        const root = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
        child = spawn(binary ?? "", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...root, "about:blank"], {
            stdio: "ignore",
        });
        let port: number | undefined;
        await pollUntil(
            async () => {
                port = parseActivePort(await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => ""))?.port;
                return port !== undefined;
            },
            { intervalMs: 100, timeoutMs: 20_000 },
        );
        web = browser({ endpoint: async () => port });
    });

    afterAll(async () => {
        await web?.disconnect();
        child?.kill("SIGKILL");
        server?.close();
        await rm(profile, { recursive: true, force: true });
    });

    // What the page wrote into #said; evaluate answers it as JSON text.
    const said = async (): Promise<string> => String(JSON.parse(await web.evaluate("document.getElementById('said').textContent", 5000)));

    test("the app's own script lists what can be pressed in its page, and nothing of what asks the person about agents", async () => {
        // The answer to opening is the page, not the empty one its tab begins with.
        expect((await web.open(`${base}/shell`)).title).toBe("Shell");
        const script = await readFile(SHELL_SCRIPT, "utf8");
        // SAFETY: the script's own answer; a field it lacks fails the comparison below.
        const read = async (): Promise<Read> => JSON.parse(await web.evaluate(script, 5000)) as Read;
        const { elements } = await read();
        expect(elements.map(({ role, name, value, enabled, actions }) => [role, name, value, enabled, actions])).toEqual([
            ["tab item", "Music pinned", "selected", true, ["select"]],
            ["button", "More", undefined, true, ["invoke", "expand"]],
            ["edit", "Address", "a.example", true, ["set_value", "focus"]],
            ["edit", "PIN", undefined, true, ["set_value", "focus"]],
            ["check box", "Dark", "on", true, ["toggle"]],
            ["button", "Back", undefined, false, ["invoke"]],
        ]);
        expect(elements[1]).toMatchObject({ x: 100, y: 0, width: 80, height: 20 });
        // The same control is the same number the next time.
        expect((await read()).elements.map(({ id }) => id)).toEqual(elements.map(({ id }) => id));
    });

    test("navigate goes in the same tab, and back returns to the page before once it has committed", async () => {
        await web.navigate(`${base}/`);
        expect((await web.snapshot()).title).toBe("Home");
        await web.click("a");
        await web.settleAfterAction();
        await web.waitForText("The second page", undefined, 5000);
        expect((await web.snapshot()).url).toBe(`${base}/second`);
        expect(await web.back()).toBe(true);
        expect((await web.snapshot()).url).toBe(`${base}/`);
    });

    test("hover moves the browser's own mouse, so :hover styles and mouseenter both answer", async () => {
        await web.navigate(`${base}/hover`);
        const before = await web.snapshot();
        expect(before.elements.map((element) => element.name)).toEqual(["Menu"]);
        // Nothing covers the menu, so the answer names nothing on top of it.
        expect(await web.hover("#menu")).toEqual({ x: expect.any(Number), y: expect.any(Number), covered: undefined });
        const after = await web.snapshot();
        expect(after.elements.map((element) => element.name)).toEqual(["Menu", "Settings"]);
        expect(await said()).toBe("entered");
    });

    test("a select takes options by value or label, fires change, and refuses what it cannot take", async () => {
        await web.navigate(`${base}/select`);
        expect(await web.selectOption("#color", ["Green"])).toEqual(["Green"]);
        expect(await said()).toBe("color=g");
        expect(await web.selectOption("#sizes", ["S", "L"])).toEqual(["S", "L"]);
        expect(await said()).toBe("sizes=S,L");
        await expect(web.selectOption("#color", ["r", "g"])).rejects.toThrow("#color takes one option, not 2.");
        await expect(web.selectOption("#color", ["Purple"])).rejects.toThrow('No option "Purple" in #color. It has: "Red", "Green", "Blue".');
        await expect(web.selectOption("#color", ["b"])).rejects.toThrow('The option "Blue" in #color is disabled.');
        await expect(web.selectOption("p", ["x"])).rejects.toThrow("p is a p, not a dropdown");
    });

    test("a file chooser a click opens is held for files, and a file input can be given them directly", async () => {
        const folder = await mkdtemp(join(tmpdir(), "intentic-upload-"));
        const first = join(folder, "report.txt");
        const second = join(folder, "photo.txt");
        await writeFile(first, "12345");
        await writeFile(second, "12");
        try {
            await web.navigate(`${base}/upload`);
            expect(web.fileChooser()).toBeUndefined();
            await web.click("#pick");
            await web.settleAfterAction();
            expect(web.fileChooser()).toEqual({ backendNodeId: expect.any(Number), multiple: true });
            await web.setFiles(undefined, [first, second]);
            expect(web.fileChooser()).toBeUndefined();
            expect(await said()).toBe("hidden:report.txt/5,photo.txt/2");
            await expect(web.setFiles(undefined, [first])).rejects.toThrow("No file chooser is open on this page.");
            await web.setFiles("#single", [second]);
            expect(await said()).toBe("single:photo.txt/2");
            await expect(web.setFiles("#single", [first, second])).rejects.toThrow("#single takes one file, not 2.");
            await expect(web.setFiles("#pick", [first])).rejects.toThrow("#pick is a button, not a file input");
            // Cancelling forgets the chooser; nothing reaches the page.
            await web.click("#pick");
            await web.settleAfterAction();
            expect(web.cancelFileChooser()).toBe(true);
            expect(web.cancelFileChooser()).toBe(false);
        } finally {
            await rm(folder, { recursive: true, force: true });
        }
    });

    test("a dialog is reported the moment it opens, holds every page call, and is answered", async () => {
        await web.navigate(`${base}/dialogs`);
        await web.click("#confirm");
        // The click answered while the dialog is still open, nobody having answered it: a call blocked behind it would
        // only have ended once it closed, or failed at its 30 s timeout.
        expect(web.dialog()).toEqual({ type: "confirm", message: "Delete 3 files?", defaultPrompt: "" });
        await web.settleAfterAction();
        await expect(web.snapshot()).rejects.toBeInstanceOf(DialogOpenError);
        await expect(web.snapshot()).rejects.toThrow('A confirm dialog is open on this page ("Delete 3 files?")');
        expect(await web.handleDialog(false)).toEqual({ type: "confirm", message: "Delete 3 files?", defaultPrompt: "" });
        expect(web.dialog()).toBeUndefined();
        expect(await said()).toBe("kept");
        await web.click("#prompt");
        expect(web.dialog()).toEqual({ type: "prompt", message: "New name?", defaultPrompt: "untitled" });
        await web.handleDialog(true, "quarterly.pdf");
        await web.settleAfterAction();
        expect(await said()).toBe("name=quarterly.pdf");
        await expect(web.handleDialog(true)).rejects.toThrow("No dialog is open on this page.");
    });

    test("a text wait ends when the page changes, matching as a person reads, and says how it stood at the deadline", async () => {
        await web.navigate(`${base}/later`);
        const ready = await web.waitForText("report ready", "Loading", 5000);
        expect(ready).toMatchObject({ met: true, textShown: true, textGoneShown: false });
        const never = await web.waitForText("Never shown", undefined, 300);
        expect(never).toMatchObject({ met: false, textShown: false, textGoneShown: null });
        expect(never.waitedMs).toBeGreaterThanOrEqual(290);
    });

    test("keys type characters, take modifiers, and Enter submits as a person's would", async () => {
        await web.navigate(`${base}/keys`);
        await web.click("#q");
        await web.press("a");
        await web.press("Shift+b");
        await web.press("ArrowLeft");
        await web.press("x");
        expect(await web.evaluate("document.getElementById('q').value", 5000)).toBe('"axB"');
        await web.press("Return");
        await web.settleAfterAction();
        expect(await said()).toBe("sent axB");
        await expect(web.press("Hyper+q")).rejects.toThrow('"Hyper+q" is not a key this browser knows how to press.');
    });
});
