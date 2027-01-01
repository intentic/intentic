// ASKS THE PROGRAM INTENTIC BROWSER'S WINDOWS ARE IN (browser.sh), on an engine, whether they do as the app says: this is
// the app's end of the socket, with a strip of a few lines in place of the app's own.
//
//   node scripts/check/windows.ts <program> <engine folder> x11|wayland
//
// Needs dbus-daemon, and Xvfb and xdotool, or Weston: presses and what is seen are only checked on X11, where a test can do both. Run
// as root it starts the program as nobody, or the page sandbox would have to be off.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, createPublicKey, type KeyObject, verify, type webcrypto, X509Certificate } from "node:crypto";
import { chownSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { type AddressInfo, createServer as createDeafServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Duplex, Readable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { BUS_CONFIG, Notices } from "./notices.ts";
import { Frames, framed } from "./wire.ts";

const [program = "", engine = "", screen = "x11"] = process.argv.slice(2);
const ANSWER_MS = 15_000;
// The engine writes its profiles down as it ends, which a busy disk takes its time with.
const END_MS = 60_000;
const NOBODY = 65_534;
const isRoot = process.getuid?.() === 0;

const home = mkdtempSync(join(tmpdir(), "browser-windows-"));
mkdirSync(join(home, "run"), { mode: 0o700 });
for (const folder of ["saved", "Downloads"]) {
    mkdirSync(join(home, folder));
}
if (isRoot) {
    chownSync(home, NOBODY, NOBODY);
    chownSync(join(home, "run"), NOBODY, NOBODY);
    chownSync(join(home, "saved"), NOBODY, NOBODY);
    chownSync(join(home, "Downloads"), NOBODY, NOBODY);
}
const log = join(home, "log");
const started: ChildProcess[] = [];

const start = (command: string, args: readonly string[], env: Record<string, string>, wire = false): ChildProcess => {
    const out = openSync(log, "a");
    const [runs, ...rest] = isRoot ? ["setpriv", `--reuid=${NOBODY}`, `--regid=${NOBODY}`, "--clear-groups", command, ...args] : [command, ...args];
    const child = spawn(runs ?? command, rest, {
        stdio: ["ignore", out, out, wire ? "pipe" : "ignore"],
        env: { PATH: process.env["PATH"], HOME: home, XDG_RUNTIME_DIR: join(home, "run"), LANG: "en_US.UTF-8", ...env },
    });
    started.push(child);
    return child;
};

const openScreen = async (): Promise<Record<string, string>> => {
    if (screen === "wayland") {
        start("weston", ["--backend=headless", "--renderer=pixman", "--socket=check", "--width=1400", "--height=900"], {});
        // As long as run.sh gives a screen.
        for (let tries = 0; !existsSync(join(home, "run/check")); tries += 1) {
            if (tries === 600) {
                throw new Error("Weston was not up within a minute");
            }
            await pause(100);
        }
        return { WAYLAND_DISPLAY: "check" };
    }
    const x = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1400x900x24", "-fbdir", home], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
    started.push(x);
    const display = await new Promise<string>((done) => (x.stdio[3] as Readable).once("data", (said: Buffer) => done(said.toString().trim())));
    return { DISPLAY: `:${display}` };
};

/** Whose cookies and storage a page has: one the program knows by name, or one of the person's other accounts. */
type Profile = string | { readonly account: number };

interface Word {
    readonly say: string;
    readonly page?: number;
    readonly window?: string;
    readonly ask?: number;
    readonly about?: string;
    readonly command?: string;
    readonly loading?: boolean;
    readonly url?: string;
    readonly speaks?: number;
    readonly press?: { readonly code: number };
    readonly area?: { readonly x: number; readonly y: number };
    readonly visible?: boolean;
    readonly fullscreen?: boolean;
    readonly count?: number;
    readonly at?: number;
    readonly whole?: boolean;
    readonly name?: string;
    readonly path?: string;
    readonly state?: string;
    readonly received?: number;
    readonly total?: number;
    readonly host?: string;
    readonly proxy?: boolean;
    readonly popup?: boolean;
    readonly print?: number;
    readonly title?: string;
    readonly pdf?: string | null;
    readonly byHand?: boolean;
    readonly profile?: Profile;
    readonly wants?: readonly string[];
    readonly on?: boolean;
    readonly pages?: readonly { readonly page: number | null; readonly processes: readonly number[] }[];
    readonly bytes: Buffer;
}

interface Answer {
    readonly id?: number;
    readonly method?: string;
    readonly params?: unknown;
    readonly result?: {
        readonly result?: { readonly value?: unknown };
        readonly cookies?: readonly { readonly name: string }[];
        readonly cssVisualViewport?: { readonly zoom?: number };
    };
    readonly error?: { readonly message: string };
}

/** The app's end: what is said is kept, asks are answered, and pages are run in over the DevTools protocol. */
class App {
    readonly words: Word[] = [];
    readonly called: string[] = [];
    readonly ended: Promise<number | null>;
    isOver = false;
    /** What is said of a page to be printed: what makes a download of it, or, where it waits for more, the file it goes to. */
    prints = (word: Word): object =>
        typeof word.pdf === "string" ? { yes: true } : { text: join(home, "saved", `${word.title?.replaceAll("/", "-")}.pdf`) };
    private readonly program: ChildProcess;
    private readonly wire: Duplex;
    private readonly waits = new Set<(word: Word) => void>();
    private readonly protocol = new Map<number, (answer: Answer) => void>();
    private readonly told = new Map<string, (given: unknown) => void>();
    private readonly frames = new Frames();
    private next = 1;

    constructor(env: Record<string, string>, more: readonly string[] = []) {
        const args = [
            "--wire=3",
            `--home=${join(home, "profile")}`,
            "--name=intentic-browser",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            `--ignore-certificate-errors-spki-list=${OWN_KEY}`,
            ...more,
        ];
        this.program = start(resolve(program), args, { ...env, LD_LIBRARY_PATH: resolve(engine) }, true);
        this.wire = this.program.stdio[3] as Duplex;
        this.ended = new Promise((done) =>
            this.program.once("exit", (code) => {
                this.isOver = true;
                done(code);
            }),
        );
        this.wire.on("data", (came: Buffer) => this.take(came));
        this.wire.on("error", () => {});
    }

    /** Holds the program as it is, as a disk that does not answer would. */
    stop(): void {
        this.program.kill("SIGSTOP");
    }

    goOn(): void {
        this.program.kill("SIGCONT");
    }

    private take(more: Buffer): void {
        for (const { line, bytes } of this.frames.take(more)) {
            this.hear({ ...(JSON.parse(line) as Omit<Word, "bytes">), bytes });
        }
    }

    private hear(word: Word): void {
        if (word.say === "protocol") {
            const answer = JSON.parse(word.bytes.toString()) as Answer;
            this.protocol.get(answer.id ?? 0)?.(answer);
            const told = `${word.page} ${answer.method}`;
            this.told.get(told)?.(answer.params);
            this.told.delete(told);
            return;
        }
        if (word.about === "file") {
            this.send({ do: "answer", ask: word.ask, status: 200, mime: "text/html" }, "<!doctype html><title>file</title>a file");
        } else if (word.about === "asset") {
            this.send({ do: "answer", ask: word.ask, status: 200, mime: "text/html" }, STRIP);
        } else if (word.about === "call") {
            this.called.push(word.command ?? "");
            this.send({ do: "answer", ask: word.ask, status: 200, mime: "application/json" }, "null");
        } else if (word.about === "download") {
            this.send({ do: "answer", ask: word.ask, text: join(home, "saved", word.name ?? "") });
        } else if (word.about === "print") {
            this.send({ do: "answer", ask: word.ask, ...this.prints(word) });
        } else if (word.about === "files") {
            this.send({ do: "answer", ask: word.ask, files: [join(home, "Downloads", GIVEN)] });
        } else if (word.about === "request" && word.url?.includes(WARNED) === true) {
            this.send(
                { do: "answer", ask: word.ask, status: 200, mime: "text/html", headers: [["Content-Security-Policy", "sandbox allow-scripts"]] },
                "<title>a warning</title><script>opener?.postMessage(origin, '*')</script>",
            );
        } else if (word.about === "request") {
            this.send({ do: "answer", ask: word.ask, yes: true, headers: [["Sec-GPC", "1"]] });
        } else if (word.say === "ask" && word.about !== "login") {
            this.send({ do: "answer", ask: word.ask, yes: true });
        }
        this.words.push(word);
        for (const wait of this.waits) {
            wait(word);
        }
    }

    send(order: object, bytes = ""): void {
        this.wire.write(framed(order, bytes));
    }

    until(what: string, is: (word: Word) => boolean): Promise<Word> {
        const said = this.words.find(is);
        return said !== undefined
            ? Promise.resolve(said)
            : new Promise((done, failed) => {
                  const wait = (word: Word): void => {
                      if (is(word)) {
                          clearTimeout(late);
                          this.waits.delete(wait);
                          done(word);
                      }
                  };
                  const late = setTimeout(() => failed(new Error(`waited for ${what}`)), ANSWER_MS);
                  this.waits.add(wait);
              });
    }

    async run(page: number, expression: string): Promise<unknown> {
        const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
        // A page on its way to its next document runs nothing, and says so. It is asked again once it is there.
        for (const until = Date.now() + ANSWER_MS; ; await pause(50)) {
            try {
                return (await this.ask(page, "Runtime.evaluate", params))?.result?.value;
            } catch (error) {
                if (!String(error).includes("Cannot find default execution context") || Date.now() > until) {
                    throw error;
                }
            }
        }
    }

    /** What a page's DevTools tell next under `method`, which nobody asked for. */
    happens(page: number, method: string): Promise<unknown> {
        return new Promise((done, failed) => {
            const late = setTimeout(() => failed(new Error(`waited for ${method}`)), ANSWER_MS);
            this.told.set(`${page} ${method}`, (given) => {
                clearTimeout(late);
                done(given);
            });
        });
    }

    /** Asks a page's DevTools for one thing. */
    ask(page: number, method: string, params: object): Promise<Answer["result"]> {
        const id = this.next++;
        return new Promise((done, failed) => {
            const late = setTimeout(() => failed(new Error(`page ${page} does not answer`)), ANSWER_MS);
            this.protocol.set(id, ({ result, error }) => {
                clearTimeout(late);
                this.protocol.delete(id);
                if (error === undefined) {
                    done(result);
                } else {
                    failed(new Error(error.message));
                }
            });
            this.send({ do: "protocol", page }, JSON.stringify({ id, method, params }));
        });
    }

    async open(page: number, url: string, profile: Profile = "web", keeps?: string): Promise<void> {
        // A page before it may have had its number, and have said the same.
        const before = this.words.length;
        this.send({ do: "page", window: WINDOW, page, profile, ground: 0xffffffff, keeps });
        this.send({ do: "go", page, url });
        const isIn = (word: Word): boolean => word.say === "loading" && word.page === page && word.loading === false;
        await this.until(`page ${page}`, (word) => isIn(word) && this.words.indexOf(word) >= before);
    }

    /** How many of what is looked for `page` has, and at which it is, once the engine has said all it has to of it. */
    async find(page: number, order: object): Promise<string> {
        const from = this.words.length;
        this.send({ do: "find", page, back: false, ...order });
        const said = (): readonly Word[] => this.words.slice(from).filter((word) => word.say === "found" && word.page === page);
        // How many there are and which it is at are said apart, and either may be the later one.
        const isKnown = (): boolean => said().some(({ whole }) => whole) && (said().at(-1)?.count === 0 || said().some(({ at }) => at !== 0));
        for (const until = Date.now() + 8000; !isKnown() && Date.now() < until;) {
            await pause(100);
        }
        // What it still says of this is not taken for the next.
        await pause(300);
        return `${said().findLast(({ at }) => at !== 0)?.at ?? 0} of ${said().at(-1)?.count}`;
    }

    /** What was said last of a window. */
    stands(window: string): Word | undefined {
        return this.words.findLast((word) => word.say === "window" && word.window === window);
    }

    lay(page: number, seen: boolean, menu = false): void {
        this.send({ do: "lay", window: WINDOW, panes: [{ page, seen, place: PLACE, over: false }], keep: [], cuts: menu ? [MENU] : [] });
    }

    /** Two pages side by side. */
    beside(left: number, right: number, menu = false): void {
        const panes = [
            { page: left, seen: true, place: LEFT, over: false },
            { page: right, seen: true, place: RIGHT, over: false },
        ];
        this.send({ do: "lay", window: WINDOW, panes, keep: [], cuts: menu ? [MENU] : [] });
    }
}

const OWN = "tauri://localhost";
const WINDOW = "browser-1";
const OTHER = "browser-2";
const AREA = { x: 50, y: 40, width: 1000, height: 700 };
const PLACE = { x: 0, y: 60, width: 1000, height: 640, viewport: 1000, tall: 700 };
// What asks Google, or has the engine fetch a model of its (main.rs `OWN_MODELS`, `AD_AUCTIONS`, `OWN_EARS`).
const GOOGLES = [
    "LanguageModel",
    "Summarizer",
    "Translator",
    "LanguageDetector",
    "SpeechRecognition",
    "webkitSpeechRecognition",
    "HTMLFencedFrameElement",
    "joinAdInterestGroup",
    "runAdAuction",
    "browsingTopics",
];
// Eight between them, where what divides them is the strip's own.
const LEFT = { ...PLACE, width: 396 };
const RIGHT = { ...PLACE, x: 404, width: 596 };
// The assistant's page over another (the desktop app's browser/room.rs), and the shade it stands on.
const OVER = { ...PLACE, x: 300, y: 200, width: 400, height: 300 };
const SHADE = { x: 0, y: 60, width: 1000, height: 640 };
const AWAY = { x: 300, y: 200, width: 600, height: 500 };
const AWAY_PLACE = { x: 0, y: 60, width: 600, height: 440, viewport: 600, tall: 500 };
/** Ctrl+F. */
const FIND_KEY = { code: 0x46, ctrl: true, shift: false, alt: false };
const MENU = { x: 500, y: 40, width: 300, height: 200 };
// What the app has the page of each window wear, which says where that is dragged by.
const WORN = readFileSync(new URL("../../../desktop-app/src-tauri/src/browser/engine/begin.css", import.meta.url), "utf8");
// The tab has a plate drawn over it, as those that stand side by side have.
const STRIP = `<!doctype html><title>strip</title><style>${WORN}</style><style>html,body{margin:0;height:100%;background:transparent}
#bar{height:60px;background:#303030}#menu{display:none;position:absolute;left:500px;top:40px;width:300px;height:200px;background:#107010}
#tabs{height:100%}#tab{position:absolute;left:300px;top:10px;width:150px;height:40px;display:flex}#tab::after{content:"";position:absolute;inset:4px 0;pointer-events:none}
#tab button{width:100px;opacity:0}</style>
<div id=app><div id=bar data-window-bar><div id=tabs><div id=tab data-tab-id=1><button></button></div></div></div></div><div id=menu></div><script>const call=(name)=>fetch("/__call/"+name,{method:"POST",body:"{}"});call("begun");addEventListener("mousedown",()=>call("pressed"));addEventListener("keydown",()=>call("typed"))</script>`;

/** A site's worker, which asks for a page of the site's where a notification of its own is pressed, or opens the one that names. */
const WORKER = `addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));
addEventListener("notificationclick", (event) => event.waitUntil(
    event.notification.data === "" ? clients.matchAll().then((all) => all.find(({ url }) => url.endsWith("/one")).focus()) : clients.openWindow(event.notification.data),
));`;

/** What `/file` is, sent as a site sends what is to be kept. */
const FILE = "kept";

/** What the person picks for a page where the app has them do it. */
const GIVEN = "given.txt";

/** What each file of `/slow/` waits for after its beginning. */
const held = new Map<string, Promise<void>>();

/** What came with each request for `/other`, a picture of another site's. */
const sent: { readonly cookie: boolean; readonly told: boolean }[] = [];

/**
 * A site whose sign-in is bound to a key of the browser's (Device Bound Session Credentials): its cookie lasts a moment,
 * and only an answer signed with the key it was given at the start brings the next one.
 */
class BoundSite {
    /** Whether each request for `/bound/page` came with a cookie that is good now. */
    readonly signedIn: boolean[] = [];
    /** How often a new cookie was asked for, and how often with the right signature. */
    asked = 0;
    proven = 0;
    private key: KeyObject | undefined;
    private given = 0;
    private readonly good = new Set<string>();

    answer(request: IncomingMessage, response: ServerResponse, origin: string): void {
        response.setHeader("cache-control", "no-store");
        const said = String(request.headers["secure-session-response"] ?? "").replaceAll('"', "");
        switch (request.url) {
            case "/bound/begin": {
                response.setHeader("secure-session-registration", '(ES256);path="/bound/start";challenge="begin"');
                response.end();
                return;
            }
            case "/bound/start": {
                this.key = keyIn(said);
                this.give(response, this.isSigned(said, "begin"), origin);
                return;
            }
            case "/bound/again": {
                this.asked += 1;
                if (!this.isSigned(said, "again")) {
                    response.writeHead(403, { "secure-session-challenge": '"again";id="session"' });
                    response.end();
                    return;
                }
                this.proven += 1;
                this.give(response, true, origin);
                return;
            }
            default: {
                const cookie = /bound=(\w+)/u.exec(request.headers.cookie ?? "")?.[1];
                this.signedIn.push(cookie !== undefined && this.good.has(cookie));
                response.end();
            }
        }
    }

    private isSigned(token: string, challenge: string): boolean {
        const [head = "", body = "", signature = ""] = token.split(".");
        return (
            this.key !== undefined &&
            signature !== "" &&
            (JSON.parse(Buffer.from(body, "base64url").toString()) as { jti?: string }).jti === challenge &&
            // allow(crypto-primitives): the site's half of a Device Bound Session, whose keys Chromium makes for ES256
            verify("sha256", Buffer.from(`${head}.${body}`), { key: this.key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))
        );
    }

    private give(response: ServerResponse, isGood: boolean, origin: string): void {
        if (!isGood) {
            response.writeHead(401);
            response.end();
            return;
        }
        this.given += 1;
        const cookie = `c${this.given}`;
        this.good.add(cookie);
        setTimeout(() => this.good.delete(cookie), BOUND_S * 1000).unref();
        response.setHeader("set-cookie", `bound=${cookie}; Max-Age=${BOUND_S}; Path=/bound; SameSite=Lax`);
        response.setHeader("content-type", "application/json");
        response.end(
            JSON.stringify({
                session_identifier: "session",
                refresh_url: "/bound/again",
                scope: { origin, include_site: false, scope_specification: [{ type: "include", domain: "*", path: "/bound/page" }] },
                credentials: [{ type: "cookie", name: "bound", attributes: "Path=/bound; SameSite=Lax" }],
            }),
        );
    }
}

/** The key a browser offers at the start, which its signed word carries in its head. */
const keyIn = (token: string): KeyObject | undefined => {
    const head = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString() || "{}") as { jwk?: webcrypto.JsonWebKey };
    return head.jwk === undefined ? undefined : createPublicKey({ key: head.jwk, format: "jwk" });
};

// Longer than a page takes to ask, shorter than a check may.
const BOUND_S = 2;
/** One of its own by each name of this computer, which are two sites to the engine. */
const bound = new BoundSite();
const neighbour = new BoundSite();

/** A certificate for `localhost` nobody signed: the engine binds no sign-in over a plain connection. */
const certificate = (name: string): { readonly key: string; readonly cert: string } => {
    const [key, cert] = [join(home, `${name}-key.pem`), join(home, `${name}.pem`)];
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "2",
        "-keyout", key, "-out", cert, "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"]); // prettier-ignore
    if (made.status !== 0) {
        throw new Error(`openssl made no certificate: ${made.stderr.toString()}`);
    }
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
};
const own = certificate("own");
const OWN_KEY = createHash("sha256")
    .update(new X509Certificate(own.cert).publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
const boundSite = createSecureServer(own, (request, response) => {
    const host = request.headers.host ?? "";
    (host.startsWith("localhost") ? bound : neighbour).answer(request, response, `https://${host}`);
});

/** A site whose certificate the engine was told nothing of. */
const stranger = createSecureServer(certificate("stranger"), (_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>stranger</title>");
});
/** The addresses the app answers in the site's place, which hears nothing of them. */
const WARNED = "/warned";
let reached = 0;

const site = createServer((request, response) => {
    reached += request.url?.startsWith(WARNED) === true ? 1 : 0;
    if (request.url === "/other") {
        sent.push({ cookie: request.headers.cookie !== undefined, told: request.headers["sec-gpc"] === "1" });
        response.setHeader("cache-control", "no-store");
        response.setHeader("set-cookie", "other=1; SameSite=None; Secure");
        response.end();
        return;
    }
    if (request.url === "/words.pdf") {
        response.setHeader("content-type", "application/pdf");
        response.end(printed);
        return;
    }
    if (request.url?.startsWith("/slow/") === true) {
        const name = request.url.slice("/slow/".length);
        const whole = FILE.repeat(50_000);
        response.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="${name}"`,
            "content-length": whole.length,
        });
        response.write(whole.slice(0, 100_000));
        void held.get(name)?.then(() => response.end(whole.slice(100_000)));
        return;
    }
    if (request.url === "/locked") {
        const isLetIn = request.headers.authorization === `Basic ${Buffer.from("admin:right").toString("base64")}`;
        response.writeHead(isLetIn ? 200 : 401, { "content-type": "text/html", ...(isLetIn ? {} : { "www-authenticate": 'Basic realm="router"' }) });
        response.end(`<!doctype html><title>${isLetIn ? "in" : "out"}</title>`);
        return;
    }
    if (request.url === "/worker.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(WORKER);
        return;
    }
    if (request.url === "/till") {
        response.setHeader("content-type", "text/html");
        response.end("<!doctype html><title>till</title><script>opener.postMessage('paid', '*'); close();</script>");
        return;
    }
    if (request.url === "/file") {
        response.setHeader("content-type", "application/octet-stream");
        response.setHeader("content-disposition", 'attachment; filename="report.bin"');
        response.end(FILE);
        return;
    }
    response.setHeader("content-type", "text/html");
    if (request.url?.startsWith("/words")) {
        const keeps = request.url === "/words/own" ? `addEventListener("keydown", (event) => { pressed++; event.preventDefault(); });` : "";
        response.end(`<!doctype html><title>words</title><p>Needle, hay, <b>nee</b>dle<p>hay<p>NEEDLE<script>let pressed = 0; ${keeps}</script>`);
        return;
    }
    const ground = request.url?.startsWith("/beside") ? "#88aaff" : "#ffcc88";
    response.end(`<!doctype html><title>page</title><body style="margin:0;background:${ground}"><script>
let ticks = 0; setInterval(() => ticks++, 200);
let drawn = 0; (function draw() { drawn++; requestAnimationFrame(draw); })();
let pressed = 0; addEventListener("click", () => pressed++);
let typed = 0; addEventListener("keydown", () => typed++);</script>`);
});

/** A connection that is open until the page closes it. Nothing else is said over it. */
site.on("upgrade", ({ headers }, socket) => {
    const key = createHash("sha1").update(`${headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    socket.on("data", () => socket.end());
    socket.on("error", () => {});
});

/** A page of `/words` as the engine prints it. */
let printed = Buffer.alloc(0);
// A site as old ones are: its https is there and says nothing. Never at a `.test` name, whose https no browser tries.
const HTTP_ALONE = "old.example.com";
const deaf = createDeafServer(() => {});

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

const checks = async (app: App, at: string, boundAt: string, env: Record<string, string>): Promise<void> => {
    const press = async (x: number, y: number): Promise<void> => {
        spawnSync("xdotool", ["mousemove", String(AREA.x + x), String(AREA.y + y), "click", "1"], { env: { ...process.env, ...env } });
        await pause(400);
    };
    // Xvfb keeps its screen in a file: a header as long as its first number says, colours of twelve bytes, rows of BGRX.
    const seen = (x: number, y: number): string => {
        const picture = readFileSync(join(home, "Xvfb_screen0"));
        const [head, row, colours] = [picture.readUInt32BE(0), picture.readUInt32BE(48), picture.readUInt32BE(76)];
        const from = head + colours * 12 + (AREA.y + y) * row + (AREA.x + x) * 4;
        return [picture[from + 2], picture[from + 1], picture[from]].map((part) => (part ?? 0).toString(16).padStart(2, "0")).join("");
    };
    const rate = async (page: number): Promise<number> => {
        const before = Number(await app.run(page, "drawn"));
        await pause(500);
        return Number(await app.run(page, "drawn")) - before;
    };

    await check("comes up", async () => ((await app.until("the engine", ({ say }) => say === "up")).speaks ?? 0) > 0);
    app.send({
        do: "open",
        window: WINDOW,
        url: `${OWN}/files/browser`,
        title: "Check",
        area: AREA,
        maximized: false,
        ground: 0xff202020,
    });
    app.send({ do: "show", window: WINDOW, quiet: false });
    await check(
        "the strip is the app's, and calls it",
        async () => (await app.until("a call", ({ command }) => command === "begun")).window === WINDOW,
    );

    if (screen === "x11") {
        await check("the system knows a window by the browser's name", async () => {
            const found = spawnSync("xdotool", ["search", "--onlyvisible", "--class", "^intentic-browser$"], { env: { ...process.env, ...env } });
            return found.stdout.toString().trim() !== "";
        });
        await check("a new window's strip has the keyboard", async () => {
            // The screen may take a moment to give a new window the keyboard.
            for (let tries = 0; tries < 20 && !app.called.includes("typed"); tries += 1) {
                spawnSync("xdotool", ["key", "a"], { env: { ...process.env, ...env } });
                await pause(300);
            }
            return app.called.includes("typed");
        });
    }

    app.lay(7, false);
    await app.open(7, `${at}/one`);
    app.lay(7, false);
    await check("a page draws before it is seen", async () => (await rate(7)) > 5);
    app.lay(7, true);
    await check("a page is as large as its place", async () => {
        await pause(400);
        return (await app.run(7, "innerWidth + 'x' + innerHeight")) === "1000x640";
    });
    if (screen === "x11") {
        await check("a page lies in its place, below the strip", async () => seen(100, 30) === "303030" && seen(100, 300) === "ffcc88");
        app.send({ do: "tell", window: WINDOW, script: "document.querySelector('#menu').style.display = 'block'" });
        app.lay(7, true, true);
        await pause(500);
        await check("a menu hangs over a page that is still seen", async () => seen(600, 150) === "107010" && seen(100, 150) === "ffcc88");
        await press(600, 150);
        await check("a press on the menu is the menu's", async () => app.called.includes("pressed") && (await app.run(7, "pressed")) === 0);
        await press(300, 600);
        await check("a press below it is the page's", async () => (await app.run(7, "pressed")) === 1);
        app.lay(7, true);
        const pressesAt = async (x: number): Promise<number> => {
            const before = app.called.filter((call) => call === "pressed").length;
            await press(x, 30);
            return app.called.filter((call) => call === "pressed").length - before;
        };
        await check("a tab has its presses whatever is drawn over it, its button's and those beside that", async () => {
            const [button, beside] = [await pressesAt(350), await pressesAt(430)];
            return button === 1 && beside === 1;
        });
        await check("the empty strip is for dragging the window by, and no press of the strip's", async () => (await pressesAt(200)) === 0);
        await check("a page's own menu, which GTK paints, is in the app's colours", async () => {
            const [plate, other] = [0xff123456, 0xff654321];
            app.send({ do: "wear", shades: { plate, picked: other, ink: other, faint: other, line: other, main: other, on_main: other } });
            await pause(300);
            spawnSync("xdotool", ["mousemove", String(AREA.x + 300), String(AREA.y + 300), "click", "3"], { env: { ...process.env, ...env } });
            await pause(900);
            // Over the first line's words, and clear of the pointer at its corner, whose edge is in every picture.
            const ground = seen(330, 304);
            spawnSync("xdotool", ["key", "Escape"], { env: { ...process.env, ...env } });
            await pause(300);
            if (ground !== "123456") {
                throw new Error(ground);
            }
            return true;
        });
        app.send({ do: "keys", web: [{ code: 0x54, ctrl: true, shift: false, alt: false }], workspace: [], after: [FIND_KEY] });
        app.send({ do: "keysTo", page: 7 });
        await pause(300);
        spawnSync("xdotool", ["key", "ctrl+t"], { env: { ...process.env, ...env } });
        await check(
            "a key of the browser's is told to the app",
            async () => (await app.until("the key", ({ say }) => say === "key")).press?.code === 0x54,
        );
    }

    await app.open(12, `${at}/words`);
    app.lay(12, true);
    await check("what is looked for in a page is counted, in any case and across its marks", async () => {
        const said = [
            await app.find(12, { text: "needle" }),
            await app.find(12, { text: "needle" }),
            await app.find(12, { text: "needle", back: true }),
            await app.find(12, { text: "needle", back: true }),
            await app.find(12, { text: "nowhere" }),
        ].join(", ");
        if (said !== "1 of 3, 2 of 3, 1 of 3, 3 of 3, 0 of 0") {
            throw new Error(said);
        }
        return true;
    });
    await check("the one it was at stays selected", async () => {
        await app.find(12, { text: "hay" });
        app.send({ do: "findEnd", page: 12 });
        await pause(300);
        return (await app.run(12, "String(getSelection())")) === "hay";
    });
    const paper = (await app.ask(12, "Page.printToPDF", {})) as { readonly data: string };
    printed = Buffer.from(paper.data, "base64");
    await app.open(13, `${at}/words.pdf`);
    app.lay(13, true);
    await check("a PDF is looked through too", async () => {
        await pause(2000);
        const said = `${await app.find(13, { text: "needle" })}, ${await app.find(13, { text: "needle" })}`;
        if (said !== "1 of 3, 2 of 3") {
            throw new Error(said);
        }
        return true;
    });
    if (screen === "x11") {
        const pressIn = async (page: number): Promise<boolean> => {
            const from = app.words.length;
            app.lay(page, true);
            app.send({ do: "keysTo", page });
            await pause(400);
            spawnSync("xdotool", ["key", "ctrl+f"], { env: { ...process.env, ...env } });
            await pause(600);
            return app.words.slice(from).some((word) => word.say === "key" && word.page === page && word.press?.code === FIND_KEY.code);
        };
        await app.open(14, `${at}/words/own`);
        await check("a key a page may use is the browser's where it does not", async () => (await pressIn(12)) && (await pressIn(13)));
        await check("and the page's where it does", async () => !(await pressIn(14)) && Number(await app.run(14, "pressed")) > 0);
        app.send({ do: "closePage", page: 14 });
    }
    app.send({ do: "closePage", page: 12 });
    app.send({ do: "closePage", page: 13 });

    await app.open(8, `${at}/two`);
    app.lay(8, true);
    await pause(300);
    await check("a page out of sight rests", async () => (await rate(7)) < 3);
    await app.open(9, `${at}/beside`);
    app.beside(8, 9);
    await pause(500);
    await check("two pages stand side by side, each as large as its pane", async () => {
        const size = "innerWidth + 'x' + innerHeight";
        return (await app.run(8, size)) === "396x640" && (await app.run(9, size)) === "596x640";
    });
    await check("both of them draw", async () => (await rate(8)) > 5 && (await rate(9)) > 5);
    if (screen === "x11") {
        await check("each lies in its own pane, with the strip's own page between them", async () => {
            app.send({
                do: "tell",
                window: WINDOW,
                script: "document.querySelector('#menu').style.display = 'none'; document.body.style.setProperty('background', '#00ff00', 'important')",
            });
            await pause(400);
            return seen(200, 300) === "ffcc88" && seen(400, 300) === "00ff00" && seen(700, 300) === "88aaff";
        });
        const keyed = (): number | undefined => app.words.findLast(({ say }) => say === "keyboard")?.page;
        await press(700, 300);
        await check("a press in one has the keyboard there", async () => keyed() === 9 && (await app.run(9, "pressed")) === 1);
        await press(200, 300);
        await check("and in the other there", async () => keyed() === 8);
        await check("a page beside it that goes elsewhere does not take it", async () => {
            app.send({ do: "go", page: 9, url: `${at}/beside/on` });
            await app.until("the page beside", ({ say, url }) => say === "address" && url === `${at}/beside/on`);
            await pause(600);
            return keyed() === 8;
        });
        app.send({
            do: "tell",
            window: WINDOW,
            script: "document.querySelector('#menu').style.display = 'block'; document.body.style.background = 'transparent'",
        });
        app.beside(8, 9, true);
        await pause(500);
        await check("a menu hangs over both", async () => seen(600, 150) === "107010" && seen(200, 150) === "ffcc88" && seen(700, 400) === "88aaff");
        const panes = [
            { page: 8, seen: true, place: PLACE, over: false },
            { page: 9, seen: true, place: OVER, over: true },
        ];
        app.send({ do: "lay", window: WINDOW, panes, keep: [], cuts: [SHADE] });
        await pause(500);
        await check(
            "one that is over the rest lies over the strip's own page too, which the others are seen through",
            async () => seen(600, 220) === "88aaff" && seen(750, 150) === "107010" && seen(100, 400) === "ffcc88",
        );
        await check("a press on it is its own, and one beside it the strip's", async () => {
            const pressed = async (): Promise<readonly number[]> => [
                Number(await app.run(8, "pressed")),
                Number(await app.run(9, "pressed")),
                app.called.filter((call) => call === "pressed").length,
            ];
            const before = await pressed();
            await press(500, 300);
            await press(100, 400);
            const after = await pressed();
            const more = after.map((count, at) => count - (before[at] ?? 0));
            if (more.join(",") !== "0,1,1") {
                throw new Error(more.join(","));
            }
            return true;
        });
        app.beside(8, 9, true);
        await pause(300);
    }
    await check("what was there is seen until all that comes is", async () => {
        const coming = { page: 7, seen: false, place: PLACE, over: false };
        app.send({ do: "lay", window: WINDOW, panes: [coming], keep: [8, 9], cuts: [] });
        await pause(400);
        const drawn = [await rate(7), await rate(8), await rate(9)];
        const looks = screen === "x11" ? [seen(100, 500), seen(700, 500)] : ["ffcc88", "88aaff"];
        if (drawn.some((frames) => frames <= 5) || looks.join(",") !== "ffcc88,88aaff") {
            throw new Error(`${drawn.join(",")} frames, ${looks.join(",")}`);
        }
        return true;
    });
    app.send({ do: "closePage", page: 9 });
    app.lay(8, true);
    await pause(300);
    await check("a page gone back to loads before it is anywhere else", async () => {
        app.send({ do: "go", page: 8, url: `${at}/three` });
        await app.until("page three", ({ say, url }) => say === "address" && url === `${at}/three`);
        await pause(500);
        const before = app.words.length;
        app.send({ do: "step", page: 8, step: "back" });
        await pause(1000);
        const said = app.words.slice(before);
        const [loads, moves] = [
            said.findIndex(({ say, loading }) => say === "loading" && loading === true),
            said.findIndex(({ say }) => say === "address"),
        ];
        return loads !== -1 && loads < moves && said[moves]?.url === `${at}/two`;
    });
    await check("a page that only moves on in itself is not said to load", async () => {
        const before = app.words.length;
        await app.run(8, "history.replaceState(null, '', '/moved')");
        await app.until("where it moved to", ({ say, page, url }) => say === "address" && page === 8 && url === `${at}/moved`);
        await app.run(8, "history.replaceState(null, '', '/two')");
        await pause(300);
        return !app.words.slice(before).some(({ say, page, loading }) => say === "loading" && page === 8 && loading === true);
    });
    await check("a link a page puts in later is the one it wrote", async () => {
        const put = "const box = document.createElement('div'); box.innerHTML = `<a href='?id=1&copy=gift'>Gift; copy</a> &#x;`;";
        return (await app.run(8, `{ ${put} box.firstChild.getAttribute("href") + box.textContent }`)) === "?id=1&copy=giftGift; copy &#x;";
    });
    await check("a page's new tab is the app's to open", async () => {
        await app.run(8, "void window.open('/tab')");
        return (await app.until("the tab", ({ say }) => say === "opens")).url === `${at}/tab`;
    });
    const asked = async (after = 0): Promise<Word> =>
        await app.until("it to be asked", ({ about, page, ask }) => about === "login" && page === 12 && (ask ?? 0) > after);
    let refused = 0;
    await check("a site that wants a name and a password is asked about by its address, and says itself what it does without", async () => {
        app.send({ do: "page", window: WINDOW, page: 12, profile: "web", ground: 0xffffffff });
        app.send({ do: "go", page: 12, url: `${at}/locked` });
        const { ask = 0, host, proxy } = await asked();
        refused = ask;
        // What was there before this one has said the same of itself.
        const before = app.words.length;
        app.send({ do: "answer", ask, yes: false });
        const isIn = ({ say, page, loading }: Word): boolean => say === "loading" && page === 12 && loading === false;
        await app.until("its page", (word) => isIn(word) && app.words.indexOf(word) >= before);
        return new URL(host ?? "").origin === new URL(at).origin && proxy === false && (await app.run(12, "document.title")) === "out";
    });
    await check("and is asked about until they do", async () => {
        app.send({ do: "go", page: 12, url: `${at}/locked` });
        const wrong = (await asked(refused)).ask;
        app.send({ do: "answer", ask: wrong, yes: true, text: "admin", password: "wrong" });
        app.send({ do: "answer", ask: (await asked(wrong)).ask, yes: true, text: "admin", password: "right" });
        for (let tries = 0; tries < 50 && (await app.run(12, "document.title")) !== "in"; tries += 1) {
            await pause(100);
        }
        const isIn = (await app.run(12, "document.title")) === "in";
        app.send({ do: "closePage", page: 12 });
        return isIn;
    });
    const keeps = async (name: string, begin: string): Promise<boolean> => {
        await app.run(8, begin);
        const file = join(home, "saved", name);
        await app.until(`${name} to be kept`, ({ say, path, state }) => say === "fetched" && path === file && state === "done");
        return readFileSync(file, "utf8") === FILE;
    };
    await check("a link to a file is a download, into the file the app names", () => keeps("report.bin", "void (location.href = '/file')"));
    await check("so is what a page made itself", () =>
        keeps(
            "made.txt",
            `{ const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob(["${FILE}"])); link.download = "made.txt"; link.click(); }`,
        ),
    );
    const slowly = async (page: number, name: string): Promise<{ readonly file: string; readonly goOn: () => void }> => {
        const { promise, resolve: goOn } = Promise.withResolvers<void>();
        held.set(name, promise);
        const file = join(home, "saved", name);
        await app.run(page, `void (location.href = '/slow/${name}')`);
        await app.until(
            `${name} to be on its way`,
            ({ say, path, state, received, total }) =>
                say === "fetched" && path === file && state === "going" && (received ?? 0) > 0 && total === 200_000,
        );
        if (existsSync(file)) {
            throw new Error(`half of ${name} has the name of all of it`);
        }
        return { file, goOn };
    };
    await check("a download says how far it is, and one nobody wants any more ends and leaves nothing", async () => {
        const { file, goOn } = await slowly(8, "unwanted.bin");
        app.send({ do: "stopFetch", path: file });
        await app.until("it to be stopped", ({ say, path, state }) => say === "fetched" && path === file && state === "stopped");
        goOn();
        await pause(500);
        return readdirSync(join(home, "saved")).every((name) => !name.startsWith("unwanted"));
    });
    await check("one goes on when its page is closed", async () => {
        await app.open(10, `${at}/one`);
        const { file, goOn } = await slowly(10, "film.bin");
        app.send({ do: "closePage", page: 10 });
        await pause(500);
        goOn();
        await app.until("the rest of it", ({ say, path, state }) => say === "fetched" && path === file && state === "done");
        await app.until("its page to be gone", ({ say, page }) => say === "pageGone" && page === 10);
        return readFileSync(file, "utf8").length === 200_000;
    });
    if (screen === "x11") {
        await check("and leaves the keyboard to the page that comes in front", async () => {
            await app.open(14, `${at}/one`);
            app.lay(14, true);
            await pause(500);
            await press(100, 300);
            const { file, goOn } = await slowly(14, "typed.bin");
            app.lay(8, true);
            app.send({ do: "keysTo", page: 8 });
            app.send({ do: "closePage", page: 14 });
            await pause(1000);
            spawnSync("xdotool", ["key", "a"], { env: { ...process.env, ...env } });
            await pause(400);
            const typed = await app.run(8, "typed");
            goOn();
            await app.until("the rest of it", ({ say, path, state }) => say === "fetched" && path === file && state === "done");
            return typed === 1;
        });
    }
    await check("and can still be stopped", async () => {
        await app.open(11, `${at}/one`);
        const { file, goOn } = await slowly(11, "left.bin");
        app.send({ do: "closePage", page: 11 });
        await pause(500);
        app.send({ do: "stopFetch", path: file });
        await app.until("it to be stopped", ({ say, path, state }) => say === "fetched" && path === file && state === "stopped");
        await app.until("its page to be gone", ({ say, page }) => say === "pageGone" && page === 11);
        goOn();
        await pause(500);
        return readdirSync(join(home, "saved")).every((name) => !name.startsWith("left"));
    });
    await check("a page that closes itself takes no window along", async () => {
        await app.run(8, "void window.close()");
        await pause(500);
        return (await app.run(8, "1 + 1")) === 2;
    });
    app.send({ do: "open", window: OTHER, url: `${OWN}/files/browser`, title: "Other", area: AWAY, maximized: false, ground: 0xff202020 });
    app.send({ do: "show", window: OTHER, quiet: true });
    await check("a page goes to another window as it stands", async () => {
        await app.run(8, "void (globalThis.kept = 42)");
        app.send({ do: "rehost", page: 8, window: OTHER });
        app.send({ do: "lay", window: OTHER, panes: [{ page: 8, seen: true, place: AWAY_PLACE, over: false }], keep: [], cuts: [] });
        await pause(800);
        const [kept, size, drawn] = [await app.run(8, "kept"), await app.run(8, "innerWidth + 'x' + innerHeight"), await rate(8)];
        if (kept !== 42 || size !== "600x440" || drawn < 5) {
            throw new Error(`${String(kept)}, ${String(size)}, ${drawn} frames`);
        }
        return screen !== "x11" || seen(AWAY.x - AREA.x + 100, AWAY.y - AREA.y + 300) === "ffcc88";
    });
    const fills = (page: number, window: string, area: object): void =>
        app.send({ do: "lay", window, panes: [{ page, seen: true, place: area, over: false }], keep: [], cuts: [] });
    // Which of the two windows are over the whole screen, and whether the page takes itself to fill it.
    const isFilled = async (page: number): Promise<string> => {
        await pause(800);
        const fillsIt = await app.run(page, "document.fullscreenElement !== null && innerHeight === outerHeight");
        return `${app.stands(WINDOW)?.fullscreen} ${app.stands(OTHER)?.fullscreen} ${String(fillsIt)}`;
    };
    const isSaid = (said: readonly string[], wanted: string): boolean => {
        if (said.join(", ") !== wanted) {
            throw new Error(`first, second, page: ${said.join(", ")}`);
        }
        return true;
    };
    await check("a page that fills the screen fills the next window's, there and back", async () => {
        await app.run(8, "document.documentElement.requestFullscreen()");
        const said = [await isFilled(8)];
        app.send({ do: "rehost", page: 8, window: WINDOW });
        fills(8, WINDOW, PLACE);
        said.push(await isFilled(8));
        app.send({ do: "rehost", page: 8, window: OTHER });
        fills(8, OTHER, AWAY_PLACE);
        said.push(await isFilled(8));
        return isSaid(said, "false true true, true false true, false true true");
    });
    await check("and gives it back there when it is no longer in front", async () => {
        app.send({ do: "lay", window: OTHER, panes: [], keep: [], cuts: [] });
        const said = [await isFilled(8)];
        fills(8, OTHER, AWAY_PLACE);
        said.push(await isFilled(8));
        return isSaid(said, "false false false, false false false");
    });
    await check("a page outlives the window it was in", async () => {
        app.send({ do: "rehost", page: 8, window: WINDOW });
        app.lay(8, true);
        app.send({ do: "close", window: OTHER });
        await app.until("the window to go", ({ say, window }) => say === "windowGone" && window === OTHER);
        return (await app.run(8, "kept")) === 42 && (await rate(8)) > 5;
    });
    if (screen === "x11") {
        await check("a page given the keyboard before it is laid has it from then on", async () => {
            app.send({ do: "keyboard", window: WINDOW });
            app.send({ do: "page", window: WINDOW, page: 50, profile: "web", ground: 0xffffffff });
            await app.until("page 50", ({ say, page }) => say === "ready" && page === 50);
            app.send({ do: "keysTo", page: 50 });
            app.send({ do: "go", page: 50, url: `${at}/one` });
            await app.until("it to be loaded", ({ say, page, loading }) => say === "loading" && page === 50 && loading === false);
            app.lay(50, true);
            await pause(500);
            const has = await app.run(50, "document.hasFocus()");
            app.lay(8, true);
            app.send({ do: "closePage", page: 50 });
            return has === true;
        });
    }
    await check("a page's cookies are read and written where its profile has them", async () => {
        await app.run(8, "document.cookie = 'its=1'");
        await app.ask(8, "Network.setCookies", { cookies: [{ name: "given", value: "1", url: at }] });
        const names = (await app.ask(8, "Network.getAllCookies", {}))?.cookies?.map(({ name }) => name) ?? [];
        return names.includes("its") && String(await app.run(8, "document.cookie")).includes("given=1");
    });
    // Two sites to the engine, and one to this server.
    const other = `${at.replace("127.0.0.1", "localhost")}/other`;
    const fetched = async (): Promise<(typeof sent)[number] | undefined> => {
        for (let times = 0; times < 2; times += 1) {
            await app.run(8, `new Promise((done) => { const picture = new Image(); picture.onerror = done; picture.src = "${other}"; })`);
        }
        return sent.at(-1);
    };
    await check("another site's cookies are let in as said", async () => (await fetched())?.cookie === true);
    app.send({ do: "others", profile: "web", open: [] });
    await check("and kept out as said", async () => (await fetched())?.cookie === false);
    app.send({ do: "others", profile: "web", open: ["127.0.0.1"] });
    await check("but of a site's pages that need them", async () => (await fetched())?.cookie === true);
    app.send({ do: "judge", on: true });
    await check("a request takes along what the app gives it", async () => (await fetched())?.told === true);
    const visit = async (page: number, there: BoundSite): Promise<boolean | undefined> => {
        await app.run(page, `fetch("/bound/page").then((said) => said.status)`);
        return there.signedIn.at(-1);
    };
    await check("a site with http alone, whose https nobody answers, comes and is never said to have failed", async () => {
        const url = `http://${HTTP_ALONE}/?first`;
        app.send({ do: "page", window: WINDOW, page: 40, profile: "web", ground: 0xffffffff });
        app.send({ do: "go", page: 40, url });
        await app.until("its page", (word) => word.page === 40 && word.say === "loading" && word.loading === false);
        const has = (say: string, address?: string): boolean =>
            app.words.some((word) => word.page === 40 && word.say === say && (address === undefined || word.url === address));
        const [came, broke] = [has("address", url), has("failed")];
        app.send({ do: "closePage", page: 40 });
        return came && !broke;
    });
    await check("a page of the first run is told that nothing plays protected video, and only the app hears it say so", async () => {
        await app.open(41, `${at}/first`);
        const heard = app.happens(41, "Runtime.bindingCalled");
        await app.run(41, `var say; Object.defineProperty(globalThis, "says", { set(given) { say = given; } }); 0`);
        await app.ask(41, "Runtime.addBinding", { name: "says" });
        const asks = `navigator.requestMediaKeySystemAccess("com.widevine.alpha", [{ initDataTypes: ["cenc"], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"' }] }])`;
        await app.run(41, `${asks}.catch(({ name }) => say(name))`);
        const { payload } = (await heard) as { readonly payload?: string };
        const left = await app.run(41, "typeof says");
        app.send({ do: "closePage", page: 41 });
        return payload === "NotSupportedError" && left === "undefined";
    });
    await check("a site can tie its sign-in to a key of the browser's", async () => {
        await app.open(10, `${boundAt}/bound/begin`);
        await app.open(11, `${boundAt.replace("localhost", "127.0.0.1")}/bound/begin`);
        await pause(1000);
        const isIn = await visit(10, bound);
        await pause((BOUND_S + 1) * 1000);
        const isStill = await visit(10, bound);
        if (isIn !== true || isStill !== true || bound.proven === 0) {
            throw new Error(`${String(isIn)}, then ${String(isStill)}, ${bound.proven} of ${bound.asked} proven`);
        }
        return true;
    });
    // As the app does it (browser/cookies.rs): what is asked of the engine by a site's address alone takes every site's keys.
    await check("and a site forgotten takes its key along, and no other's", async () => {
        const told = app.happens(10, "Network.deviceBoundSessionsAdded");
        await app.ask(10, "Network.enableDeviceBoundSessions", { enable: true });
        const { sessions } = (await told) as { readonly sessions: readonly { readonly key: { readonly site: string } }[] };
        const its = sessions.filter(({ key }) => key.site === "https://localhost");
        for (const { key } of its) {
            await app.ask(10, "Network.deleteDeviceBoundSession", { key });
        }
        await app.ask(10, "Network.enableDeviceBoundSessions", { enable: false });
        await app.ask(10, "Storage.clearDataForOrigin", { origin: boundAt, storageTypes: "cookies,local_storage" });
        const proven = bound.proven;
        await pause((BOUND_S + 1) * 1000);
        const [isIn, isNeighbourIn] = [await visit(10, bound), await visit(11, neighbour)];
        if (sessions.length !== 2 || isIn !== false || bound.proven !== proven || isNeighbourIn !== true) {
            throw new Error(`${sessions.length} sessions, ${String(isIn)}, the neighbour ${String(isNeighbourIn)}`);
        }
        return true;
    });
    await app.open(9, `${OWN}/files/local`, "files", OWN);
    await pause(500);
    await check("a page on a file is the app's, and calls nothing of it", async () => {
        const called = app.called.length;
        const status = await app.run(9, `fetch("/__call/begun", { method: "POST", body: "{}" }).then((said) => said.status)`);
        return (await app.run(9, "document.body.textContent")) === "a file" && status === 403 && app.called.length === called;
    });
    await check("a site's page is never on the app's address", async () => {
        const fate = await app.run(8, `fetch("${OWN}/files/local").then(() => "read", () => "refused")`);
        await app.run(8, `void (location.href = "${OWN}/files/local")`);
        await pause(500);
        return fate === "refused" && (await app.run(8, "location.pathname")) === "/two";
    });
    await check("a page that crashes is told to the app, and takes no other along", async () => {
        // allow(silent-catch): never answers, for the page it was sent to is gone.
        app.ask(10, "Page.crash", {}).catch(() => undefined);
        await app.until("the crash", ({ say, page }) => say === "crashed" && page === 10);
        return (await app.run(8, "1 + 1")) === 2;
    });
    await check("a page is offered no payment window of the engine's, which would not come up", async () => {
        return (await app.run(8, "isSecureContext && typeof PaymentRequest")) === "undefined";
    });
    await check("a page is offered no sign-in question of the engine's, which it would wait for in vain", async () => {
        return (await app.run(8, "isSecureContext && typeof IdentityCredential")) === "undefined";
    });
    await check("a page is offered nothing that asks Google, or fetches a model of its", async () => {
        const has = `isSecureContext && ${JSON.stringify(GOOGLES)}.filter((name) => name in globalThis || name in navigator || name in document).join()`;
        const left = await app.run(8, has);
        if (left !== "") {
            throw new Error(String(left));
        }
        return true;
    });
    await check("a link out of a page that is held to its site is the app's to open, and one that comes back is followed", async () => {
        const [from, elsewhere] = [app.words.length, at.replace("127.0.0.1", "localhost")];
        const follow = (to: string): Promise<unknown> =>
            app.run(8, `void document.body.appendChild(Object.assign(document.createElement("a"), { href: ${JSON.stringify(to)} })).click()`);
        app.send({ do: "hold", page: 8, site: "127.0.0.1" });
        await follow(`${elsewhere}/out`);
        const { page } = await app.until("the link", ({ say, url }) => say === "link" && url === `${elsewhere}/out`);
        const stayed = await app.run(8, "location.pathname");
        await follow(`${elsewhere}/in?back=${encodeURIComponent(at)}`);
        const isAt = (word: Word, path: string): boolean =>
            word.say === "address" && word.page === 8 && word.url?.startsWith(`${elsewhere}/${path}`) === true && app.words.indexOf(word) >= from;
        await app.until("the sign-in", (word) => isAt(word, "in"));
        app.send({ do: "hold", page: 8 });
        await follow(`${at}/two`);
        await app.until("the page it was on", (word) => word.say === "address" && word.url === `${at}/two` && app.words.indexOf(word) > from);
        return page === 8 && stayed === "/two" && !app.words.some((word) => isAt(word, "out"));
    });
    if (screen === "x11") {
        await check("a page made larger is as it was made at a word", async () => {
            const comesTo = async (is: (size: number) => boolean): Promise<boolean> => {
                for (let tries = 0; tries < 50; tries += 1) {
                    const { cssVisualViewport } = (await app.ask(8, "Page.getLayoutMetrics", {})) ?? {};
                    if (is(cssVisualViewport?.zoom ?? 0)) {
                        return true;
                    }
                    await pause(100);
                }
                return false;
            };
            app.lay(8, true);
            await press(300, 600);
            spawnSync("xdotool", ["key", "ctrl+plus"], { env: { ...process.env, ...env } });
            const isLarger = await comesTo((size) => size > 1);
            app.send({ do: "resetZoom", page: 8 });
            return isLarger && (await comesTo((size) => size === 1));
        });
    }
    await check("a page opened behind is out of sight, and one an agent works in takes itself to be in front", async () => {
        await app.open(39, `${at}/ticks`);
        const [behind, wide] = [await app.run(39, "document.visibilityState"), await app.run(39, "innerWidth")];
        await app.ask(39, "Emulation.setFocusEmulationEnabled", { enabled: true });
        const agents = await app.run(39, "document.visibilityState + ' ' + document.hasFocus()");
        app.send({ do: "closePage", page: 39 });
        return behind === "hidden" && wide === AREA.width && agents === "visible true";
    });
    const behind = Array.from({ length: 13 }, (_, one) => 40 + one);
    const [busy = 0, linked = 0, ...rest] = behind;
    // How far each one's clock gets in three seconds.
    const clocks = async (): Promise<Map<number, number>> => {
        const ticks = (): Promise<number[]> => Promise.all(behind.map(async (page) => Number(await app.run(page, "ticks"))));
        const before = await ticks();
        await pause(3000);
        return new Map((await ticks()).map((now, one) => [behind[one] ?? 0, now - (before[one] ?? 0)]));
    };
    let goesOn = false;
    await check("a page long behind others rests, but one that holds a lock, and does what it is asked once it is woken", async () => {
        await Promise.all(behind.map((page) => app.open(page, `${at}/ticks`)));
        await app.run(busy, "void navigator.locks.request('open', { mode: 'shared' }, () => new Promise(() => {}))");
        await app.run(linked, "globalThis.socket = new WebSocket(`ws://${location.host}`); void 0");
        let rests = false;
        for (let tries = 0; tries < 10 && !rests; tries += 1) {
            const went = await clocks();
            rests = went.get(busy) !== 0 && rest.some((page) => went.get(page) === 0);
            goesOn = went.get(linked) !== 0;
        }
        // Again and again, as the app does: woken once, it soon rests anew.
        const wake = (): Promise<unknown> => Promise.all(rest.map((page) => app.ask(page, "Page.setWebLifecycleState", { state: "active" })));
        await wake();
        const waking = setInterval(() => void wake(), 4000);
        const woken = await Promise.all(rest.map((page) => app.run(page, "new Promise((done) => setTimeout(() => done(true), 1000))")));
        clearInterval(waking);
        return rests && woken.every((is) => is === true);
    });
    await check("one with a connection open goes on, and rests once that is closed", async () => {
        const isOpen = await app.run(linked, "socket.readyState === WebSocket.OPEN");
        await app.run(linked, "socket.close()");
        // The engine looks at it once a minute.
        let rests = false;
        for (let tries = 0; tries < 25 && !rests; tries += 1) {
            rests = (await clocks()).get(linked) === 0;
        }
        for (const page of behind) {
            app.send({ do: "closePage", page });
        }
        return goesOn && isOpen === true && rests;
    });
    await check("the app may answer in a site's place, in a page and in a window it opened, and the site hears nothing", async () => {
        const [opened, judged] = [app.words.length, new Set<boolean | undefined>()];
        const said = `new Promise((done) => { addEventListener("message", ({ data }) => { warned.close(); done(data); }, { once: true }); const warned = open("${WARNED}", "", "popup,width=400,height=300"); })`;
        const origin = await app.run(8, said);
        await app.open(6, `${at}${WARNED}`);
        for (const word of app.words.slice(opened)) {
            if (word.about === "request" && word.url?.endsWith(WARNED) === true) {
                judged.add(word.popup);
            }
        }
        const title = await app.run(6, "document.title");
        app.send({ do: "closePage", page: 6 });
        return origin === "null" && title === "a warning" && judged.size === 2 && reached === 0;
    });
    await check("a site that cannot prove what it is can be gone on to, from the engine's own page", async () => {
        const address = `https://localhost:${(stranger.address() as AddressInfo).port}/`;
        app.send({ do: "page", window: WINDOW, page: 5, profile: "web", ground: 0xffffffff });
        app.send({ do: "go", page: 5, url: address });
        const failed = await app.until("it to fail", ({ say, page }) => say === "failed" && page === 5);
        const comes = async (what: string): Promise<void> => {
            for (let tries = 0; tries < 50 && (await app.run(5, what)) !== true; tries += 1) {
                await pause(100);
            }
        };
        await comes("document.getElementById('proceed-link') !== null");
        // The line the app takes away (page.rs `MADE_OURS`), the way back it puts its own in the place of, and the way on, are found by these names.
        const has = await app.run(
            5,
            "['enhanced-protection-message', 'primary-button', 'details-button', 'proceed-link'].every((id) => document.getElementById(id) !== null) && loadTimeDataRaw.type === 'SSL'",
        );
        await app.run(5, "document.getElementById('details-button').click(); document.getElementById('proceed-link').click()");
        await comes("document.title === 'stranger'");
        const [title, name] = [await app.run(5, "document.title"), failed.name];
        app.send({ do: "closePage", page: 5 });
        if (has !== true || title !== "stranger" || name !== "ERR_CERT_AUTHORITY_INVALID") {
            throw new Error(`${String(has)}, ${String(title)}, ${name}`);
        }
        return true;
    });
    // A page asks for it only on a site that nobody on the way can change.
    const SCREEN = "navigator.mediaDevices.getDisplayMedia({ video: true })";
    const wantsScreen = (): number => app.words.filter(({ about, wants }) => about === "permission" && wants?.includes("screen") === true).length;
    // On Wayland it is the desktop's to show, and here is none.
    if (screen === "x11") {
        await check("a page asks for the screen, and is said to see it until it does no more", async () => {
            const sees = (on: boolean): Promise<Word> =>
                app.until(`the picture ${String(on)}`, (word) => word.say === "watches" && word.page === 8 && word.on === on);
            const got = await app.run(
                8,
                `${SCREEN}.then((stream) => { globalThis.stream = stream; return stream.getVideoTracks()[0].getSettings().deviceId; }, String)`,
            );
            await sees(true);
            await app.run(8, "stream.getTracks().forEach((track) => track.stop())");
            await sees(false);
            return String(got).startsWith("screen:") && wantsScreen() === 1;
        });
    }
    await check("a window it opened may not see the screen, and nobody is asked", async () => {
        const before = wantsScreen();
        const turned = await app.run(
            8,
            `(() => { const own = open("/popup", "", "popup,width=400,height=300"); return new Promise((done) => { own.onload = () => own.${SCREEN}.then(() => "seen", ({ name }) => name).then((said) => { own.close(); done(said); }); }); })()`,
        );
        return turned === "NotAllowedError" && wantsScreen() === before;
    });
    await check("another site's window a page pays in tells it so, and goes", async () => {
        const till = `${at.replace("127.0.0.1", "localhost")}/till`;
        const pays = `new Promise((done) => {
            addEventListener("message", ({ data }) => { const wait = setInterval(() => till.closed && (clearInterval(wait), done(data)), 50); }, { once: true });
            const till = open("${till}", "", "popup,width=600,height=600");
        })`;
        return (await app.run(8, pays)) === "paid";
    });
    await app.run(8, "void window.open('/popup', '', 'width=400,height=300')");
    app.send({ do: "closePage", page: 7 });
    await check(
        "a page goes when it is told to",
        async () => (await app.until("it to go", ({ say, page }) => say === "pageGone" && page === 7)).page === 7,
    );
    await check("a page is said to be heard", async () => {
        const isHeard = ({ say, page }: Word): boolean => say === "sounds" && page === 8;
        const wasHeard = app.words.some(isHeard);
        await app.run(8, "const sound = new AudioContext(); const tone = sound.createOscillator(); tone.connect(sound.destination); tone.start()");
        await app.until("a sound", isHeard);
        return !wasHeard;
    });
    await check("one made under the number of another is that one alone", async () => {
        const isOf8 = ({ page }: Word): boolean => page === 8;
        for (let round = 0; round < 5; round += 1) {
            // All of it there to be done at once, as the app says it.
            app.stop();
            app.send({ do: "closePage", page: 8 });
            app.send({ do: "page", window: WINDOW, page: 8, profile: "web", ground: 0xffffffff });
            app.send({ do: "go", page: 8, url: `${at}/again${round}` });
            const from = app.words.length;
            app.goOn();
            const isReady = ({ say }: Word): boolean => say === "ready";
            for (let tries = 0; tries < 50 && !app.words.slice(from).some((word) => isOf8(word) && isReady(word)); tries += 1) {
                await pause(100);
            }
            // What would still be said of the one before.
            await pause(500);
            const said = app.words.slice(from).filter(isOf8);
            const ready = said.findIndex(isReady);
            if (ready < 0 || said.slice(ready).some(({ say }) => say === "pageGone")) {
                throw new Error(said.map(({ say }) => say).join(", "));
            }
        }
        await app.until("the last one's page", ({ say, page, url }) => say === "address" && page === 8 && url === `${at}/again4`);
        return (await app.run(8, "location.pathname")) === "/again4";
    });
    await check("no page is said to be wanted, and no window to be the engine's own, that nobody pressed for", async () => {
        return !app.words.some(({ say }) => say === "wants" || say === "stray");
    });
    app.stop();
    app.send({ do: "quit" });
    const again = new App(env);
    await pause(2000);
    const isEarly = again.words.length > 0 || again.isOver;
    app.goOn();
    await check("ends whatever is open, with every page let go of", async () => {
        const code = await Promise.race([app.ended, pause(END_MS, "nothing", { ref: false })]);
        if (code !== 0) {
            throw new Error(String(code));
        }
        return !readFileSync(log, "utf8").includes("ends without a page");
    });
    await check("a page's request for a file begins in the person's downloads", async () => {
        const kept = JSON.parse(readFileSync(join(home, "profile/web/Preferences"), "utf8")) as { selectfile?: { last_directory?: string } };
        return kept.selectfile?.last_directory === join(home, "Downloads");
    });
    await check("one started meanwhile waits for it, and comes up", async () => {
        await again.until("the engine", ({ say }) => say === "up");
        return !isEarly;
    });
    again.send({ do: "quit" });
    await again.ended;
};

/** The program with its window up, and the strip in it. */
const comesUp = async (app: App): Promise<void> => {
    await app.until("the engine", ({ say }) => say === "up");
    app.send({
        do: "open",
        window: WINDOW,
        url: `${OWN}/files/browser`,
        title: "Check",
        area: AREA,
        maximized: false,
        ground: 0xff202020,
    });
    app.send({ do: "show", window: WINDOW, quiet: false });
    await app.until("its strip", ({ command }) => command === "begun");
};

/** What comes of a site's notification that is pressed: never a window of Chrome's own beside the browser's. */
const notified = async (app: App, at: string, notices: Notices): Promise<void> => {
    await comesUp(app);
    await app.open(1, `${at}/one`);
    // Out of sight, a page is asked for nothing until it is seen.
    app.lay(1, true);
    await app.run(1, "Notification.requestPermission()");
    await app.open(2, `${at}/two`);
    app.lay(2, true);
    const by = (what: string): string => `Notification.requestPermission().then(async () => { ${what} })`;
    const OWN_ONE = by(`await new Promise((done) => { globalThis.kept = new Notification("news", { body: "a line" }); kept.onshow = done; })`);
    const workers = (data: string): string =>
        by(
            `await navigator.serviceWorker.register("/worker.js"); await (await navigator.serviceWorker.ready).showNotification("news", { data: "${data}" })`,
        );
    /** The app hears `say` once what page 1 put up with `shows` is pressed. */
    const pressed = async (shows: string, say: string, action?: string): Promise<Word> => {
        const before = notices.given.length;
        await app.run(1, shows);
        for (let tries = 0; tries < 100 && notices.given.length === before; tries += 1) {
            await pause(50);
        }
        if (shows === OWN_ONE && action === undefined) {
            app.send({ do: "step", page: 1, step: "reload" });
            await pause(1000);
        }
        const from = app.words.length;
        notices.press(notices.given.at(-1)?.id ?? 0, action);
        return await app.until(`it to be said (${say})`, (word) => word.say === say && app.words.indexOf(word) >= from);
    };
    await check("a notification pressed when its page is gone is said to the app, by its site", async () => {
        const { url, profile } = await pressed(OWN_ONE, "stray");
        return url === `${at}/` && profile === "web" && notices.given.at(-1)?.title === "news";
    });
    await check(
        "so is where its settings are",
        async () => (await pressed(OWN_ONE, "stray", "settings")).url === "chrome://settings/content/notifications",
    );
    await check("and what a site's worker opens", async () => (await pressed(workers("/letter"), "stray")).url === `${at}/letter`);
    await check(
        "a page out of sight that a site's worker asks for is said to be wanted",
        async () => (await pressed(workers(""), "wants")).page === 1,
    );
    await check("the developer tools are a window that stays", async () => {
        const from = app.words.length;
        app.send({ do: "inspect", page: 2, x: 5, y: 5 });
        await pause(2000);
        const { targetInfos = [] } = (await app.ask(2, "Target.getTargets", { filter: [{}] })) as { targetInfos?: { readonly url: string }[] };
        return targetInfos.some(({ url }) => url.startsWith("devtools://")) && !app.words.slice(from).some(({ say }) => say === "stray");
    });
    await check("and nothing of all that keeps the program from its end", async () => {
        app.send({ do: "quit" });
        const code = await Promise.race([app.ended, pause(END_MS, "nothing", { ref: false })]);
        return code === 0 && !readFileSync(log, "utf8").includes("ends without a page");
    });
};

/** What the system has counted of each process a page can be in, in ticks, by the number the engine calls it by. */
const ticks = (): ReadonlyMap<number, number> => {
    const all = new Map<number, number>();
    for (const process of readdirSync("/proc").filter((entry) => /^\d+$/u.test(entry))) {
        try {
            const called = readFileSync(`/proc/${process}/cmdline`, "utf8");
            const number = called.includes(` --user-data-dir=${home}/`) ? / --renderer-client-id=(\d+) /u.exec(called)?.[1] : undefined;
            if (number !== undefined) {
                const fields = readFileSync(`/proc/${process}/stat`, "utf8").split(") ").at(-1)?.split(" ") ?? [];
                all.set(Number(number), Number(fields[11]) + Number(fields[12]));
            }
        } catch {
            // It ended meanwhile.
        }
    }
    return all;
};

/** Waits until it `is`, as long as an answer may take. */
const goes = async (what: string, is: () => boolean | Promise<boolean>): Promise<void> => {
    for (const until = Date.now() + ANSWER_MS; !(await is()); await pause(100)) {
        if (Date.now() > until) {
            throw new Error(`waited for ${what}`);
        }
    }
};

/** The person signed in to one site three times over: as they are everywhere, and with two other accounts. */
const accounts = async (begins: () => App, at: string): Promise<void> => {
    const [one, two] = [{ account: 1 }, { account: 2 }];
    const kept = (account: { readonly account: number }): string => join(home, `profile/account-${account.account}`);
    const SIGNED = "[document.cookie, localStorage.getItem('who')].join()";
    const signIn = async (app: App, page: number, who: string): Promise<unknown> =>
        await app.run(page, `document.cookie = "who=${who}; max-age=9999"; localStorage.setItem("who", "${who}")`);
    const before = begins();
    await comesUp(before);
    before.send({ do: "others", profile: one, open: [] });
    await before.open(1, `${at}/one`);
    await check("an account nobody has open is not read", async () => !existsSync(kept(one)));
    await before.open(2, `${at}/one`, one);
    await before.open(3, `${at}/one`, two);
    await check("one site has cookies and storage of its own in each account", async () => {
        await signIn(before, 1, "main");
        await signIn(before, 2, "one");
        await signIn(before, 3, "two");
        const said = [await before.run(1, SIGNED), await before.run(2, SIGNED), await before.run(3, SIGNED)].join(" ");
        if (said !== "who=main,main who=one,one who=two,two") {
            throw new Error(said);
        }
        return true;
    });
    await check("other sites' cookies are kept out of an account as was said before it was open", async () => {
        const other = `${at.replace("127.0.0.1", "localhost")}/other`;
        const has = async (page: number): Promise<boolean | undefined> => {
            for (let times = 0; times < 2; times += 1) {
                await before.run(page, `new Promise((done) => { const picture = new Image(); picture.onerror = done; picture.src = "${other}"; })`);
            }
            return sent.at(-1)?.cookie;
        };
        return (await has(2)) === false && (await has(3)) === true;
    });
    await check("a window a page opens is signed in as that page is", async () => {
        const who = `new Promise((done) => { const opened = open("/one", "", "popup,width=400,height=300"); opened.onload = () => { done(opened.document.cookie); opened.close(); }; })`;
        return (await before.run(2, who)) === "who=one";
    });
    await check("a page brought back finds its sign-in, one that was to last until the browser ends as well", async () => {
        await before.run(2, `document.cookie = "brief=1"`);
        before.send({ do: "closePage", page: 2 });
        await pause(2000);
        await before.open(4, `${at}/one`, one);
        return (await before.run(4, "document.cookie")) === "who=one; brief=1";
    });
    before.send({ do: "quit" });
    await before.ended;

    const after = begins();
    await comesUp(after);
    await after.open(1, `${at}/one`);
    await after.open(2, `${at}/one`, one);
    await after.open(3, `${at}/one`, two);
    await check("each is signed in still once the browser was started again", async () => {
        const said = [await after.run(1, SIGNED), await after.run(2, SIGNED), await after.run(3, SIGNED)].join(" ");
        return said === "who=main,main who=one; brief=1,one who=two,two";
    });
    await check("one the person has done with is gone from the disk, and no other", async () => {
        after.send({ do: "closePage", page: 2 });
        after.send({ do: "forget", profile: one });
        await goes("its folder to go", () => !existsSync(kept(one)));
        return existsSync(kept(two)) && (await after.run(3, SIGNED)) === "who=two,two" && (await after.run(1, SIGNED)) === "who=main,main";
    });
    await check("so is one a download still comes with, which goes on", async () => {
        const { promise, resolve: goOn } = Promise.withResolvers<void>();
        held.set("last.bin", promise);
        const file = join(home, "saved/last.bin");
        const isSaid =
            (as: string) =>
            (word: Word): boolean =>
                word.say === "fetched" && word.path === file && word.state === as;
        await after.run(3, "void (location.href = '/slow/last.bin')");
        await after.until("it to be on its way", (word) => isSaid("going")(word) && (word.received ?? 0) > 0);
        after.send({ do: "closePage", page: 3 });
        after.send({ do: "forget", profile: two });
        await goes("its folder to go", () => !existsSync(kept(two)));
        goOn();
        await after.until("the rest of it", isSaid("done"));
        after.send({ do: "quit" });
        await after.ended;
        return readFileSync(file, "utf8").length === 200_000 && !existsSync(kept(two)) && !existsSync(kept(one));
    });
};

/** How large each page of `pdf` is, in millimetres. */
const sheetsOf = (pdf: string): readonly string[] =>
    [...pdf.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/gu)].map(([, ...size]) =>
        size.map((points) => Math.round((Number(points) * 25.4) / 72)).join("x"),
    );

/** Pages printed as on Intentic OS, where the app says what becomes of each. */
const printing = async (app: App, at: string, env: Record<string, string>): Promise<void> => {
    const isAsk = ({ about }: Word): boolean => about === "print";
    /** The next word there `is` after what `then` did. */
    const next = (what: string, is: (word: Word) => boolean, then: () => unknown): Promise<Word> => {
        const from = app.words.length;
        void then();
        return app.until(what, (word) => is(word) && app.words.indexOf(word) >= from);
    };
    const made = (file: string, then: () => unknown): Promise<Word> =>
        next(`${file} to be laid out`, ({ say, path, state }) => say === "fetched" && path === file && state !== "going", then);
    const keep = app.prints;
    await check("a page printed is a PDF among the downloads", async () => {
        await app.run(1, "document.title = 'A page, 1/2'; setTimeout(print)");
        const { path = "" } = await app.until("the page's PDF", ({ say, state }) => say === "fetched" && state === "done");
        const { title, popup, pdf, byHand } = app.words.findLast(isAsk) ?? {};
        printed = readFileSync(path);
        const isAsked = title === "A page, 1/2" && popup === false && pdf === null && byHand === false;
        return isAsked && path.endsWith("/A page, 1-2.pdf") && sheetsOf(printed.toString("latin1")).every((sheet) => sheet === "210x297");
    });
    const file = (name: string): string => join(home, "saved", name);
    // A sheet of the app's is up: it is laid out once at once, and again as the person says.
    const sheet = { width: 100, height: 150, across: false, ground: false };
    app.prints = (word) => ({ yes: true, text: file(`${word.print}.pdf`), sheet });
    await check("one that waits on the person is laid out on the paper they say, as often as they do, until it has gone on", async () => {
        // Its own paper holds until they say another.
        await app.run(1, "document.head.insertAdjacentHTML('beforeend', '<style>@page { size: 120mm 80mm }</style>')");
        const asked = await next("it to be asked", isAsk, () => app.send({ do: "print", page: 1 }));
        const { print = 0, byHand } = asked;
        await app.until("the first", ({ path, state }) => path === file(`${print}.pdf`) && state === "done");
        const first = sheetsOf(readFileSync(file(`${print}.pdf`), "latin1"));
        const lay = (name: string, more: object): Promise<Word> =>
            made(file(name), () => app.send({ do: "layOut", print, path: file(name), sheet: { ...sheet, ...more } }));
        await lay("across.pdf", { width: 215.9, height: 279.4, across: true });
        const second = sheetsOf(readFileSync(file("across.pdf"), "latin1"));
        app.send({ do: "go", page: 1, url: `${at}/?printed` });
        await app.until("it to go on", ({ say, page, url }) => say === "address" && page === 1 && url?.endsWith("/?printed") === true);
        const gone = await lay("gone.pdf", {});
        app.send({ do: "printEnds", print });
        const over = await lay("over.pdf", {});
        const said = JSON.stringify([byHand, first[0], second[0], gone.state, over.state, existsSync(file("gone.pdf"))]);
        if (said !== '[true,"120x80","279x216","failed","failed",false]') {
            throw new Error(said);
        }
        return true;
    });
    await check("a window that prints itself and closes in one breath is there until it was printed", async () => {
        const writes = `(() => {
            const own = open("", "", "width=500,height=500");
            own.document.write("<title>Receipt</title><h1>Paid</h1>");
            own.document.close();
            own.onpagehide = () => (globalThis.isGone = true);
            own.print();
            own.close();
            return own.closed;
        })()`;
        let isClosed: unknown;
        const { print = 0, title, popup } = await next("it to be asked", isAsk, async () => (isClosed = await app.run(1, writes)));
        await app.until("its PDF", ({ path, state }) => path === file(`${print}.pdf`) && state === "done");
        await made(file("again.pdf"), () => app.send({ do: "layOut", print, path: file("again.pdf"), sheet }));
        const before = await app.run(1, "globalThis.isGone === true");
        app.send({ do: "printEnds", print });
        await goes("the window to go", async () => (await app.run(1, "globalThis.isGone === true")) === true);
        const said = JSON.stringify([title, popup, before, readFileSync(file("again.pdf")).length > 1000]);
        if (said !== '["Receipt",true,false,true]') {
            throw new Error(`${said}, closed: ${String(isClosed)}`);
        }
        return true;
    });
    await check("a sandbox's page has a window printed that nobody sees", async () => {
        app.send({ do: "page", window: WINDOW, page: 4, profile: "workspace", ground: 0xffffffff, keeps: at });
        app.send({ do: "go", page: 4, url: `${at}/beside` });
        await app.until("it to be there", ({ say, page, loading }) => say === "loading" && page === 4 && loading === false);
        const writes = `(() => {
            const own = open("about:blank#intentic-print", "", "popup");
            own.document.write("<title>notes.md</title><h1>Notes</h1>");
            own.document.close();
            own.print();
            own.close();
        })()`;
        const seen = (): string =>
            screen === "x11"
                ? spawnSync("xdotool", ["search", "--onlyvisible", "--name", "."], { env: { ...process.env, ...env } }).stdout.toString()
                : "";
        const before = seen();
        const { print = 0, title, page } = await next("it to be asked", isAsk, () => app.run(4, writes));
        const { state } = await app.until("its PDF", ({ path }) => path === file(`${print}.pdf`));
        const isUnseen = seen() === before;
        app.send({ do: "printEnds", print });
        app.send({ do: "closePage", page: 4 });
        const said = JSON.stringify([title, page, state, isUnseen]);
        if (said !== '["notes.md",4,"done",true]') {
            throw new Error(said);
        }
        return true;
    });
    app.prints = keep;
    // Pressed as a person does, by the viewer's own button and by the keyboard, which only X11 lets a test do.
    if (screen !== "x11") {
        return;
    }
    const viewer = { print: { x: 932, y: 28 }, page: { x: 600, y: 400 } };
    await app.open(2, `${at}/words.pdf`);
    app.lay(2, true);
    for (const [name, press] of [
        ["button", [viewer.print]],
        ["keyboard", [viewer.page, "ctrl+p"]],
    ] as const) {
        await check(`a PDF printed by the ${name} is that PDF, and no picture of what shows it`, async () => {
            await pause(2500);
            const from = app.words.length;
            const isKept = (word: Word): boolean => word.say === "fetched" && word.state === "done" && app.words.indexOf(word) >= from;
            for (const one of press) {
                const said =
                    typeof one === "string"
                        ? ["key", one]
                        : ["mousemove", `${AREA.x + PLACE.x + one.x}`, `${AREA.y + PLACE.y + one.y}`, "click", "1"];
                spawnSync("xdotool", said, { env: { ...process.env, ...env } });
                await pause(500);
            }
            const { path = "" } = await app.until("the PDF", isKept);
            const { pdf, byHand } = app.words.findLast(isAsk) ?? {};
            return path.endsWith("/words.pdf") && readFileSync(path).equals(printed) && pdf === `${at}/words.pdf` && byHand === (name === "keyboard");
        });
    }
};

/** The program as it is on Intentic OS, where it sees none of the person's files and no printer. */
const apart = async (app: App, at: string, env: Record<string, string>): Promise<void> => {
    writeFileSync(join(home, "Downloads", GIVEN), "of the person's");
    await comesUp(app);
    await app.open(1, `${at}/`);
    app.lay(1, true);
    await check("a file a page asks for is picked in the app", async () => {
        const asks = `new Promise((done) => {
            const input = Object.assign(document.createElement("input"), { type: "file" });
            input.onchange = async () => done(await input.files[0].text());
            input.click();
        })`;
        return (await app.run(1, asks)) === "of the person's";
    });
    await check("the app hears which processes a page is in, in numbers alone, and what that page uses is counted there", async () => {
        await app.open(3, `${at.replace("127.0.0.1", "localhost")}/beside`);
        await app.run(3, `document.title = "Ada at her bank"`);
        // A frame of another site's is in a process of its own, or in one with that site's page.
        const frame = `Object.assign(document.createElement("iframe"), { src: "${at}/words", onload: done })`;
        await app.run(3, `new Promise((done) => document.body.append(${frame}))`);
        app.send({ do: "processes" });
        const { say, bytes, ...rest } = await app.until("the processes", (word) => word.say === "processes");
        const said = `${bytes.length} bytes and ${JSON.stringify(rest)}`;
        const processesOf = (page: number | null): readonly number[] => rest.pages?.find((one) => one.page === page)?.processes ?? [];
        const before = ticks();
        const used = (page: number): number => {
            const [main = 0] = processesOf(page);
            return (ticks().get(main) ?? Number.NaN) - (before.get(main) ?? 0);
        };
        // Until it was given half a second, which a busy computer takes its time with.
        for (const until = Date.now() + ANSWER_MS; used(3) < 50 && Date.now() < until;) {
            await app.run(3, "for (const until = Date.now() + 200; Date.now() < until;) {}");
        }
        const isWhole = processesOf(3).length === 2 && processesOf(1).length === 1 && processesOf(null).length === 1;
        const isNumbers = /^0 bytes and \{"pages":\[(?:\{"page":(?:\d+|null),"processes":\[[\d,]+\]\},?)+\]\}$/u.test(said);
        if (!isWhole || !isNumbers || used(3) < 50 || used(1) > 25) {
            throw new Error(`${say}: ${said}, ${used(3)} and ${used(1)} ticks`);
        }
        app.send({ do: "closePage", page: 3 });
        return true;
    });
    await check("a sandbox's page tells the app things with no process begun for it, after it was loaded again too", async () => {
        const source = readFileSync(new URL("../../../desktop-app/src-tauri/src/browser/engine/tells.js", import.meta.url), "utf8");
        app.send({ do: "page", window: WINDOW, page: 3, profile: "workspace", ground: 0xffffffff, keeps: at });
        await app.ask(3, "Page.enable", {});
        await app.ask(3, "Page.addScriptToEvaluateOnNewDocument", { source });
        const heard: unknown[] = [];
        const said = async (nth: number): Promise<void> => {
            const document = app.happens(3, "Page.frameNavigated");
            app.send({ do: "go", page: 3, url: `${at}/beside?${nth}` });
            await document;
            await app.ask(3, "Runtime.addBinding", { name: "intenticTellSay" });
            await app.run(3, "new Promise((done) => (document.readyState === 'complete' ? done() : addEventListener('load', () => done())))");
            const before = Math.max(...ticks().keys());
            for (let one = 0; one < 5; one++) {
                const told = app.happens(3, "Runtime.bindingCalled");
                const took = await app.run(3, `__INTENTIC_TELL__("intentic://window?do=bar&nth=${nth}.${one}")`);
                heard.push(took, (await told) as unknown);
                await pause(100);
            }
            const begun = [...ticks().keys()].filter((number) => number > before);
            if (begun.length > 0) {
                throw new Error(`${begun.length} processes begun`);
            }
        };
        await said(1);
        await said(2);
        const names = await app.run(3, "String(globalThis.intenticTellSay)");
        app.send({ do: "closePage", page: 3 });
        const links = heard.filter((_, index) => index % 2 === 1).map((given) => (given as { readonly payload: string }).payload);
        return names === "undefined" && heard.filter((one) => one === true).length === 10 && new Set(links).size === 10;
    });
    await check("a page is told that it cannot write into files", async () => (await app.run(1, "typeof showSaveFilePicker")) === "undefined");
    await printing(app, at, env);
    app.send({ do: "quit" });
    await app.ended;
};

try {
    const env = await openScreen();
    await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
    await new Promise<void>((done) => boundSite.listen(0, "127.0.0.1", done));
    await new Promise<void>((done) => stranger.listen(0, "127.0.0.1", done));
    await new Promise<void>((done) => deaf.listen(0, "127.0.0.1", done));
    const mute = (deaf.address() as AddressInfo).port;
    const [plain, secure] = [site, boundSite].map((server) => (server.address() as AddressInfo).port);
    const old = `--host-resolver-rules=MAP ${HTTP_ALONE}:80 127.0.0.1:${plain},MAP ${HTTP_ALONE}:443 127.0.0.1:${mute}`;
    await checks(new App(env, [old]), `http://127.0.0.1:${plain}`, `https://localhost:${secure}`, env);
    await accounts(() => new App(env), `http://127.0.0.1:${plain}`);
    await apart(new App(env, ["--picks"]), `http://127.0.0.1:${plain}`, env);
    const bus = join(home, "run/bus");
    writeFileSync(join(home, "bus.conf"), BUS_CONFIG);
    start("dbus-daemon", [`--config-file=${join(home, "bus.conf")}`, "--nofork", `--address=unix:path=${bus}`], {});
    for (let tries = 0; tries < 100 && !existsSync(bus); tries += 1) {
        await pause(50);
    }
    const notices = await Notices.on(bus);
    await notified(new App({ ...env, DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}` }), `http://127.0.0.1:${plain}`, notices);
    notices.end();
} catch (error) {
    failures += 1;
    console.log(`FAIL  ${screen}  ${String(error)}`);
}
if (failures > 0) {
    writeFileSync(1, `${readFileSync(log, "utf8").split("\n").slice(-20).join("\n")}\n`);
}
for (const child of started.toReversed()) {
    child.kill();
}
site.close();
deaf.close();
boundSite.close();
stranger.close();
await pause(500);
rmSync(home, { recursive: true, force: true });
process.exit(failures === 0 ? 0 : 1);
