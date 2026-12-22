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
    // A field as React holds one (its own `value` on the element, and an input event that changes nothing it already saw
    // ignored), a rich editor that takes typed text into its own and answers any other write to its DOM by drawing that
    // again, a password field, and a menu whose command listens inside the item.
    "/editors": `<!doctype html><title>Editors</title><input id="name" aria-label="Name"><input id="pw" type="password" aria-label="Password">
<div id="rich" contenteditable="true" role="textbox" aria-label="Message"><p>old</p></div>
<ul role="menu"><li role="menuitem" aria-label="Archive"><div id="inner">Archive</div></li></ul><p id="said">none</p>
<script>var say = function (text) { document.getElementById('said').textContent = text; };
var field = document.getElementById('name'), native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'), seen = '';
Object.defineProperty(field, 'value', { configurable: true, get: function () { return native.get.call(this); }, set: function (v) { seen = String(v); native.set.call(this, v); } });
field.addEventListener('input', function () { var now = native.get.call(field); if (now !== seen) { seen = now; say('state=' + now); } });
var rich = document.getElementById('rich'), model = 'old', draw = function () { rich.innerHTML = '<p>' + model + '</p>'; };
rich.addEventListener('input', function (e) { if (e.inputType === 'insertText') { model = rich.textContent; say('model=' + model); } else draw(); });
new MutationObserver(function () { if (rich.textContent !== model) draw(); }).observe(rich, { childList: true, subtree: true, characterData: true });
document.getElementById('inner').addEventListener('click', function () { say('archived'); });</script>`,
}));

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

    test("there is nothing to go back to in a tab with no history", async () => {
        const opened = await web.open(`${base}/`);
        expect(opened.title).toBe("Home");
        expect(await web.back()).toBe(false);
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

    test("a password never comes back in a page's snapshot", async () => {
        await web.navigate(`${base}/editors`);
        await web.fill("#pw", "hunter2");
        expect(await web.evaluate("document.getElementById('pw').value", 5000)).toBe('"hunter2"');
        const page = await web.snapshot();
        expect(page.elements.find((element) => element.name === "Password")).toMatchObject({ role: "password" });
        expect(JSON.stringify(page)).not.toContain("hunter2");
    });

    test("filling reaches what the page keeps: a framework's own state, and a rich editor's text", async () => {
        await web.navigate(`${base}/editors`);
        expect(await web.fill("#name", "Ada")).toBeUndefined();
        expect(await said()).toBe("state=Ada");
        await web.fill("#rich", "hello there");
        expect(await said()).toBe("model=hello there");
        await expect(web.fill("#said", "x")).rejects.toThrow("#said is a p, which cannot be typed into.");
    });

    test("filling with submit presses Enter in the field", async () => {
        await web.navigate(`${base}/keys`);
        await web.fill("#q", "quarterly", true);
        await web.settleAfterAction();
        expect(await said()).toBe("sent quarterly");
    });

    test("a click lands where a person's pointer would, so a menu listening inside its item hears it", async () => {
        await web.navigate(`${base}/editors`);
        await web.click("[role=menuitem]");
        expect(await said()).toBe("archived");
    });

    test("a stale ref, a selector matching nothing and one matching several each say so in words", async () => {
        await web.navigate(`${base}/select`);
        await expect(web.click("e999")).rejects.toThrow("e999 is not on this page any more: take a new snapshot");
        await expect(web.click("#nothing")).rejects.toThrow('Nothing on this page matches "#nothing"');
        await expect(web.click("select")).rejects.toThrow('2 elements match "select"');
    });
});
