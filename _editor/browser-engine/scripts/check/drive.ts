// ASKS AN ENGINE WHETHER IT CAN CARRY INTENTIC BROWSER, through the window host.cc opens: what the strip can make
// that window do, and what each page in it then says it saw. Run by run.sh beside it, with Node and nothing installed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [screen = "", port = "", site = "", extension = "", host = ""] = process.argv.slice(2);
// Cisco's decoder, which an engine plays H.264 with where the computer has it (run.sh).
const hasCiscos = process.env["OPENH264_LIBRARY"] !== undefined;
const DEBUGGING = `http://127.0.0.1:${port}/json`;
const ANSWER_MS = 8_000;
const CONTROL = 4;

interface Debugged {
    readonly url: string;
    readonly webSocketDebuggerUrl: string;
}

const until = async <T>(what: string, look: () => Promise<T | undefined>): Promise<T> => {
    const deadline = Date.now() + 30_000;
    for (;;) {
        // allow(silent-catch): a page that is not there yet is what we are waiting for; the wait itself says so when it ends.
        const found = await look().catch(() => undefined);
        if (found !== undefined && found !== false) {
            return found;
        }
        if (Date.now() > deadline) {
            throw new Error(`waited thirty seconds for ${what}`);
        }
        await pause(100);
    }
};

class Page {
    private readonly socket: WebSocket;
    private next = 1;

    private constructor(socket: WebSocket) {
        this.socket = socket;
    }

    static async open(url: string): Promise<Page> {
        const socket = new WebSocket(url);
        await new Promise((done, failed) => {
            socket.addEventListener("open", done);
            socket.addEventListener("error", failed);
        });
        return new Page(socket);
    }

    command(method: string, params: object = {}): Promise<unknown> {
        const id = this.next++;
        return new Promise((done, failed) => {
            const late = setTimeout(() => failed(new Error(`${method}: no answer`)), ANSWER_MS);
            const listen = (event: MessageEvent): void => {
                const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
                if (message.id !== id) {
                    return;
                }
                clearTimeout(late);
                this.socket.removeEventListener("message", listen);
                if (message.error === undefined) {
                    done(message.result);
                } else {
                    failed(new Error(`${method}: ${message.error.message}`));
                }
            };
            this.socket.addEventListener("message", listen);
            this.socket.send(JSON.stringify({ id, method, params }));
        });
    }

    async run(expression: string): Promise<unknown> {
        const answer = (await this.command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true })) as {
            result?: { value?: unknown };
            exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } };
        };
        if (answer.exceptionDetails !== undefined) {
            const { exception, text } = answer.exceptionDetails;
            throw new Error(String(exception?.description ?? exception?.value ?? text));
        }
        return answer.result?.value;
    }
}

const pageAt = (address: string): Promise<Page> =>
    until(address, async () => {
        const pages = (await (await fetch(`${DEBUGGING}/list`)).json()) as Debugged[];
        const found = pages.find(({ url }) => url === `${site}${address}`);
        if (found === undefined) {
            return undefined;
        }
        const page = await Page.open(found.webSocketDebuggerUrl);
        // The list names a page by where it is going, while it may still show the empty one it began with.
        return (await page.run("document.readyState === 'complete' && location.href")) === found.url ? page : undefined;
    });

const stripOf = async (window: number): Promise<(request: string) => Promise<string>> => {
    const strip = await pageAt(`/strip.html?window=${window}`);
    await until(
        "the strip's way to the host",
        async () => (await strip.run("typeof ask === 'function' && typeof hostQuery === 'function'")) === true,
    );
    return async (request) => String(await strip.run(`ask(${JSON.stringify(request)})`));
};

let failures = 0;
const check = async (name: string, look: () => Promise<boolean>): Promise<void> => {
    let reason = "";
    const good = await look().catch((error: unknown) => {
        reason = `: ${error instanceof Error ? error.message : String(error)}`;
        return false;
    });
    failures += good ? 0 : 1;
    console.log(`${good ? "pass" : "FAIL"}  ${screen}  ${name}${reason}`);
};

const paints = async (page: Page): Promise<boolean> => Number(await page.run("frames500()")) > 10;

const windowChecks = async (): Promise<void> => {
    const ask = await stripOf(1);
    const first = await ask(`open ${site}/page.html?first web`);
    const second = await ask(`open ${site}/page.html?second web`);
    await ask(`open ${site}/page.html?third other`);
    const [one, two, three] = [await pageAt("/page.html?first"), await pageAt("/page.html?second"), await pageAt("/page.html?third")];
    await ask(`front ${first}`);

    await check("a page has no way to the host", async () => (await one.run("typeof hostQuery")) === "undefined");
    await check("a tab behind another knows it is hidden", () =>
        until("hidden", async () => (await two.run("document.visibilityState")) === "hidden"),
    );
    await one.run("document.cookie = 'who=me; path=/'");
    await check("tabs of one profile share their sign-ins", async () => (await two.run("document.cookie")) === "who=me");
    await check("another profile does not see them", async () => (await three.run("document.cookie")) === "");

    await ask("menu 40 30 300 260");
    await pageAt("/menu.html");
    await check("a page keeps running under a menu", () => paints(one));
    await ask("hide-menu");

    const born = await one.run("born");
    const other = await ask(`detach ${first}`);
    const back = await stripOf(Number(other));
    await check("a tab moves to a window of its own without reloading", async () => (await one.run("born")) === born);
    await check("and is drawn there", () => until("a picture", () => paints(one)));
    await back(`attach ${first} 1`);
    await check("and back", async () => (await one.run("born")) === born);

    await ask(`front ${first}`);
    await one.run("void signIn()");
    await pageAt("/popup.html");
    await check("a sign-in window comes up as a tab that can answer its page", () =>
        until("the answer", async () => (await one.run("said")) === "signed in"),
    );

    if (screen === "x11") {
        await ask(`front ${second}`);
        await ask(`focus ${second}`);
        await two.run("document.getElementById('field').focus()");
        await pause(300);
        for (const [key, modifiers] of [
            ["L", CONTROL],
            ["T", CONTROL],
            ["A", 0],
        ] as const) {
            await ask(`key ${key.charCodeAt(0)} ${modifiers}`);
            await pause(300);
        }
        const events = await ask("events");
        await check("the window takes Ctrl+L from a page", async () => events.includes("accelerator 7"));
        await check("a key can be taken before the page sees it", async () => events.includes("before the page: ctrl+t"));
        await check("the page gets the other keys", async () => String(await two.run("keys.join()")) === "a");
    } else {
        console.log(`skip  ${screen}  keys: a Weston with no screen has no keyboard`);
    }

    // Crash this page itself, rather than racing a navigation away from its main frame. That has no answer, for the page it
    // was sent to is gone, or says why it was refused.
    let answer = "an answer";
    three.command("Page.crash").catch((error: Error) => (answer = error.message));
    await check("a page that crashes is told to the window", () =>
        until("the crash", async () => (await ask("events")).includes("crashed 3")).catch((error: Error) => {
            throw new Error(`${error.message} (${answer})`);
        }),
    );
    await check("and takes nothing else with it", async () => (await two.run("1 + 1")) === 2);
};

const videoChecks = async (): Promise<void> => {
    const ask = await stripOf(1);
    await ask(`open ${site}/video.html web`);
    const video = await pageAt("/video.html");
    await check("VP9 video plays", async () => (await video.run("vp9()")) === true);
    await check("AV1 and Opus play from a file", async () => (await video.run("av1File()")) === true);
    await check("AV1 and Opus play as a stream", async () => (await video.run("av1Stream()")) === true);
    await check("AAC is heard", async () => (await video.run("aac()")) === true);
    const plays = ['audio/mp4; codecs="mp4a.40.2"', "AudioDecoder mp4a.40.2"];
    if (hasCiscos) {
        await check("H.264 and AAC play from a file", async () => (await video.run("h264File()")) === true);
        await check("H.264 and AAC play as a stream", async () => (await video.run("h264Stream()")) === true);
        await check("and go on after a jump", async () => (await video.run("h264Jump()")) === true);
        plays.push('video/mp4; codecs="avc1.640015"', "VideoDecoder avc1.640015");
    }
    await check(`sites hear that ${hasCiscos ? "H.264 plays, and H.265 does" : "H.264 and H.265 do"} not`, async () => {
        const said = String(await video.run("plays()"));
        if (said.split(", ").toSorted().join(", ") !== plays.toSorted().join(", ")) {
            throw new Error(`it says it plays ${said}`);
        }
        return true;
    });
};

// Only in the default profile, where CEF keeps extensions.
const extensionChecks = async (): Promise<void> => {
    const { webSocketDebuggerUrl } = (await (await fetch(`${DEBUGGING}/version`)).json()) as Debugged;
    const engine = await Page.open(webSocketDebuggerUrl);
    await engine.command("Extensions.loadUnpacked", { path: extension });
    const ask = await stripOf(1);
    await ask(`open ${site}/page.html?extension default`);
    const page = await pageAt("/page.html?extension");
    const said = (key: string): Promise<unknown> => page.run(`document.documentElement.dataset.${key}`);
    await check("an extension's script runs in a page", () => until("the script", async () => (await said("content")) === "ran"));
    await check("and reaches the extension's own process", () => until("the reply", async () => (await said("background")) === "hello back"));
    await check("an extension blocks a request", async () => (await page.run("fetch('/blocked.js').then(() => false, () => true)")) === true);
};

// Every process the host started, asked of Linux rather than of the browser. Seccomp 2 is a filter in force.
const sandboxChecks = async (): Promise<void> => {
    const status = (pid: string, field: string): string =>
        new RegExp(`^${field}:\\s*(\\d+)`, "m").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? "";
    const processes = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
    const renderers: string[] = [];
    for (const pid of processes) {
        try {
            const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
            if (command.includes("--type=renderer") && command.includes(join(extension, ".."))) {
                renderers.push(pid);
            }
        } catch {
            // allow(silent-catch): it ended while we were looking.
        }
    }
    await check("page processes run in the sandbox", async () => renderers.length > 0 && renderers.every((pid) => status(pid, "Seccomp") === "2"));
    await check("not as root, and not told to run without it", async () => {
        const command = readFileSync(`/proc/${host}/cmdline`, "utf8");
        return status(host, "Uid") !== "0" && !command.includes("--no-sandbox");
    });
};

try {
    await windowChecks();
    await videoChecks();
    await extensionChecks();
    await sandboxChecks();
} catch (error) {
    failures++;
    console.log(`FAIL  ${screen}  ${error instanceof Error ? error.message : String(error)}`);
}
console.log(`${screen}: ${failures === 0 ? "this engine passes" : `${failures} failed`}`);
process.exit(failures === 0 ? 0 : 1);
