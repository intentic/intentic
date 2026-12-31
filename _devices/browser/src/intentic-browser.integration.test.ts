import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pollUntil } from "@intentic/base/async";
import { browser, type ConsoleEntry, type IntenticBrowser, intenticBrowser } from "./index.js";

/* Intentic Browser as this package reaches it, over a socket that answers as the desktop app's by_device.rs does: which tab is
   acted on, that none of the person's is sent anywhere, whose world a script runs in, and what a tab that ends leaves behind. */

type Asked = Readonly<Record<string, unknown>>;

const OWN = { id: 9, title: "", url: "https://b.example/", site: "https://b.example", agent: true };
const TABS = [
    { id: 3, title: "Inbox", url: "https://mail.example/", site: "https://mail.example", agent: false },
    { id: 5, title: "Music", url: "https://music.example/", site: "https://music.example", agent: false, front: true },
];

describe("Intentic Browser over its socket", () => {
    let folder: string;
    let server: Server | undefined;
    let door: IntenticBrowser;
    const asked: Asked[] = [];
    const sockets: Socket[] = [];

    // What the page of a tab answers a script with; anything else the browser is asked is answered with nothing.
    const start = async (answer: (asked: Asked) => unknown = () => undefined, speaks = 1): Promise<void> => {
        server = createServer((socket) => {
            sockets.push(socket);
            socket.on("error", () => undefined);
            const say = (line: unknown): void => void socket.write(`${JSON.stringify(line)}\n`);
            say({ ready: true, speaks });
            createInterface({ input: socket }).on("line", (line) => {
                const { id, ...request } = JSON.parse(line) as Asked;
                asked.push(request);
                try {
                    const standing: unknown =
                        request["do"] === "look" ? { paused: false, sites: { "https://mail.example": "read" }, tabs: asked.some((earlier) => earlier["do"] === "open") ? [...TABS, OWN] : TABS } : request["do"] === "open" ? { tab: 9 } : request["do"] === "hear" ? { dialog: null } : null;
                    say({ id, is: answer(request) ?? standing });
                } catch (error) {
                    say({ id, error: String(error instanceof Error ? error.message : error) });
                }
            });
        });
        const listening = server;
        await new Promise<void>((resolve) => listening.listen(join(folder, "browser.sock"), resolve));
    };
    const tell = (line: unknown): void => {
        for (const socket of sockets) {
            socket.write(`${JSON.stringify(line)}\n`);
        }
    };

    beforeEach(async () => {
        folder = await mkdtemp(join(tmpdir(), "intentic-browser-door-"));
        door = intenticBrowser(join(folder, "browser.sock"));
        asked.length = 0;
        sockets.length = 0;
    });
    afterEach(async () => {
        door.close();
        for (const socket of sockets) {
            socket.destroy();
        }
        server?.close();
        server = undefined;
        await rm(folder, { recursive: true, force: true });
    });

    const until = async (holds: () => Promise<boolean>): Promise<void> => expect(await pollUntil(holds, { intervalMs: 5, timeoutMs: 2000 })).toBe(true);

    const evaluated = (value: unknown): unknown => ({ result: { value } });

    it("lists the person's tabs as theirs, and acts on the one in front where none was chosen", async () => {
        await start((request) => (request["method"] === "Runtime.evaluate" ? evaluated("the page's words") : undefined));
        const web = browser({ reach: door });
        expect(await web.tabs()).toEqual([
            { id: "5", title: "Music", url: "https://music.example/", active: false, theirs: true },
            { id: "3", title: "Inbox", url: "https://mail.example/", active: false, theirs: true },
        ]);
        expect(await web.current()).toMatchObject({ id: "5", chosen: false });
        expect(await web.text()).toBe("the page's words");
        expect(await web.current()).toMatchObject({ id: "5", chosen: true });
        // Nothing turns the page's Runtime on, which it could tell.
        expect(asked.map(({ method }) => method).filter((method) => method !== undefined)).toEqual(["Runtime.evaluate"]);
    });

    it("opens an address beside the person's tab instead of sending that away", async () => {
        await start((request) => (request["method"] === "Runtime.evaluate" ? evaluated({}) : undefined));
        const web = browser({ reach: door });
        await web.navigate("https://b.example/");
        expect(await web.current()).toMatchObject({ id: "9", chosen: true });
        expect(asked.find((request) => request["do"] === "open")).toEqual({ do: "open", url: "https://b.example/" });
        expect(asked.some(({ method }) => method === "Page.navigate")).toBe(false);
        // The tab it is in is its own by now, and goes there itself.
        void web.navigate("https://c.example/").catch(() => undefined);
        await until(async () => asked.some((request) => request["method"] === "Page.navigate" && request["tab"] === 9));
    });

    it("runs what the agent wrote among the page's own scripts, and everything else apart from them", async () => {
        await start((request) => {
            if (request["own"] === true) {
                throw new Error("No script of an agent's own runs in this page.");
            }
            return request["method"] === "Runtime.evaluate" ? evaluated({ name: "Play", sensitive: false }) : undefined;
        });
        const web = browser({ reach: door });
        expect(await web.describe("#play")).toEqual({ name: "Play", sensitive: false });
        await expect(web.evaluate("document.cookie", 1000)).rejects.toThrow("No script of an agent's own runs in this page.");
    });

    it("leaves the tab it changes to behind what the person has in front", async () => {
        await start((request) => (request["method"] === "Runtime.evaluate" ? evaluated({}) : undefined));
        await browser({ reach: door }).selectTab("3");
        expect(asked.some((request) => request["do"] === "front")).toBe(false);
        await door.front("3");
        expect(asked).toContainEqual({ do: "front", tab: 3 });
    });

    it("knows the question a page stood still for before it was looked at, and one that opens later", async () => {
        await start((request) => (request["do"] === "hear" ? { dialog: { type: "confirm", message: "Leave?" } } : undefined));
        const web = browser({ reach: door });
        await expect(web.snapshot()).rejects.toThrow(/confirm dialog is open on this page \("Leave\?"\)/);
        expect(await web.handleDialog(true)).toMatchObject({ message: "Leave?" });
        tell({ tab: 5, method: "Page.javascriptDialogOpening", params: { type: "alert", message: "Saved" } });
        tell({ tab: 3, method: "Page.javascriptDialogOpening", params: { type: "alert", message: "of another tab" } });
        await until(async () => web.dialog()?.message === "Saved");
    });

    it("reads what a page logged as it is asked, and an uncaught error by where it was", async () => {
        await start((request) => {
            if (request["method"] === "Console.enable") {
                tell({ tab: 5, method: "Console.messageAdded", params: { message: { source: "console-api", level: "warning", text: "low memory", url: "https://music.example/a.js", line: 7 } } });
                tell({ tab: 5, method: "Console.messageAdded", params: { message: { source: "console-api", level: "log", text: "Uncaught", url: "https://music.example/a.js", line: 9 } } });
            }
            return undefined;
        });
        const web = browser({ reach: door });
        const entries: ConsoleEntry[] = [
            { at: undefined, level: "warning", source: "console", text: "low memory", where: "https://music.example/a.js:7" },
            { at: undefined, level: "error", source: "exception", text: "An uncaught error.", where: "https://music.example/a.js:9" },
        ];
        expect(await web.console()).toEqual({ entries, dropped: 0 });
        // Said over by the browser each time, and not twice here.
        expect((await web.console()).entries).toHaveLength(2);
        expect(asked.map(({ method }) => method)).toContain("Console.disable");
    });

    it("comes back to a tab whose page went to rest, and to a browser that started again", async () => {
        await start((request) => (request["method"] === "Runtime.evaluate" ? evaluated("words") : undefined));
        const web = browser({ reach: door });
        await web.text();
        const heard = (): number => asked.filter((request) => request["do"] === "hear").length;
        tell({ tab: 5, gone: true });
        await until(async () => (await web.text()) === "words" && heard() === 2);
        sockets.splice(0).forEach((socket) => socket.destroy());
        await until(async () => (await web.text().catch(() => "")) === "words" && heard() === 3);
        expect(heard()).toBe(3);
    });

    it("says what is in the way where the browser is not there, or is of another version", async () => {
        await expect(browser({ reach: door }).tabs()).rejects.toThrow("Intentic Browser on this computer is not reachable");
        await start(undefined, 2);
        await expect(browser({ reach: door }).tabs()).rejects.toThrow("of another version");
    });
});
