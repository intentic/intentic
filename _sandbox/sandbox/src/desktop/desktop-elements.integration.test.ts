import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopError, decodePng } from "@intentic/desktop-automation";
import { MARK_COLOURS } from "@intentic/desktop-automation/marks";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { z } from "zod";
import { releaseDisplay } from "../browser/cast/display.js";
import { agentDesktop, DESKTOP_KEY, desktopAvailable, ownerHandedBack } from "./agent-desktop.js";
import { desktopRouter } from "./desktop-tools.js";

/* The sandbox desktop's controls by name, the way an agent reaches them: a marked screenshot, a click aimed by one of
   its refs, typing, and set_value without the pointer, on a GTK 3 form (yad) and on a page in Chromium, through the real
   router, display, window manager and accessibility reader (cua-driver over AT-SPI). Stands down where the desktop has
   no reader, which only a DesktopError from reading a real window's controls says. */

const ABSENT_ON_CI = "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it";
const YAD = "/usr/bin/yad";

const x11 = requires(desktopAvailable() && existsSync(YAD), "the browser pack's Xvfb, ffmpeg and xdotool, and yad", { absentOnCi: ABSENT_ON_CI });

let playwright: typeof import("playwright") | undefined;
try {
    playwright = await import("playwright");
} catch {
    playwright = undefined;
}
const chromiumPath = playwright?.chromium.executablePath();

const FORM = "MarksForm";
const work = mkdtempSync(join(tmpdir(), "desktop-elements-"));

// The form, started through a script so its answer lands in a file the test can read once it is accepted.
const formScript = (out: string): string => {
    const script = join(work, `form-${String(Date.now())}.sh`);
    writeFileSync(script, `exec ${YAD} --form --title=${FORM} --field=Name --field=Email --field=Remember:CHK --button=OK:0 > ${out}\n`);
    return `sh ${script}`;
};

// What `read` answers once it answers anything, failing with `what` if it never does within `timeout`.
const until = async <T>(what: string, read: () => Promise<T | undefined>, timeout = 15_000): Promise<T> =>
    await waitFor(
        async () => {
            const value = await read();
            if (value === undefined) {
                throw new Error(`${what} never happened`);
            }
            return value;
        },
        { timeout, interval: 100 },
    );

// A window on the desktop whose title has `title` in it, once it is mapped.
const windowTitled = async (title: string) => {
    const desk = await agentDesktop();
    return await until(`a window titled "${title}" opening`, async () => (await desk.screen.windows()).find((window) => window.title.includes(title)));
};

const closeWindowsTitled = async (title: string): Promise<void> => {
    const desk = await agentDesktop();
    for (const window of await desk.screen.windows()) {
        if (window.title.includes(title) && window.pid !== undefined) {
            try {
                process.kill(window.pid);
            // allow(silent-catch): a program that already ended has nothing left to close
            } catch {
                continue;
            }
        }
    }
    // Gone before this returns: a window still closing changes the shared desktop under the next test that looks at it
    // (desktop-tools' "the screen did not change" read Chromium's closing window as a change).
    await until(`the windows titled "${title}" closing`, async () => ((await desk.screen.windows()).some((window) => window.title.includes(title)) ? undefined : true));
};

// Why the desktop cannot read a window's controls, asked of a real window as an agent's ui_elements would ask it;
// undefined when it can.
const readerMissing = async (): Promise<string | undefined> => {
    const desk = await agentDesktop();
    await desk.screen.launch(formScript(join(work, "probe.out")));
    try {
        const window = await windowTitled(FORM);
        await desk.screen.elements(window.id);
        return undefined;
    } catch (error) {
        if (error instanceof DesktopError) {
            return error.message;
        }
        throw error;
    } finally {
        await closeWindowsTitled(FORM);
    }
};

const missing = x11.runs ? await readerMissing() : "the desktop itself";
const reader = requires(missing === undefined, `a reader of the desktop's controls (cua-driver over AT-SPI), which said: ${missing ?? ""}`, {
    absentOnCi: ABSENT_ON_CI,
});
const chromium = requires(reader.runs && chromiumPath !== undefined && existsSync(chromiumPath), "Playwright's Chromium beside the desktop's reader", {
    absentOnCi: ABSENT_ON_CI,
});

const CallResultSchema = z.object({
    content: z.array(z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional() })),
    isError: z.boolean(),
});

type CallResult = z.infer<typeof CallResultSchema>;

const router = desktopRouter();
let id = 0;
const call = async (name: string, args: Record<string, unknown> = {}): Promise<CallResult> => {
    id += 1;
    const answer = await router.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    return CallResultSchema.parse(answer?.result);
};

const text = (result: CallResult): string => result.content.flatMap((part) => (part.text === undefined ? [] : [part.text])).join("\n");

const refFor = (legend: string, name: string): string => {
    const ref = new RegExp(`^\\[\\d+\\] [^"]+ "${name}".* ref=(\\S+)$`, "m").exec(legend)?.[1];
    if (ref === undefined) {
        throw new Error(`no mark for "${name}" in:\n${legend}`);
    }
    return ref;
};

// How many pixels of the image are the first mark's colour: a marked screenshot has its outline and label in it.
const firstMarkPixels = (result: CallResult): number => {
    const image = decodePng(Buffer.from(result.content.find((part) => part.type === "image")?.data ?? "", "base64"));
    const [red, green, blue] = MARK_COLOURS[0] ?? [0, 0, 0];
    let count = 0;
    for (let at = 0; at < image.data.length; at += 3) {
        count += image.data[at] === red && image.data[at + 1] === green && image.data[at + 2] === blue ? 1 : 0;
    }
    return count;
};

afterAll(async () => {
    if (x11.runs) {
        await closeWindowsTitled(FORM);
        // The page's window under either title: Send renames it to what was sent.
        await closeWindowsTitled("Signup page");
        await closeWindowsTitled("Sent Ada");
    }
    ownerHandedBack();
    releaseDisplay(DESKTOP_KEY);
    rmSync(work, { recursive: true, force: true });
});

describe.skipIf(!reader.runs)(reader.title("a GTK form on the sandbox's desktop, by its controls"), () => {
    test("a marked screenshot, a click by its ref, typing, then set_value fill the form", async () => {
        const out = join(work, "form.out");
        expect((await call("open", { command: formScript(out) })).isError).toBe(false);
        const form = await windowTitled(FORM);
        const shot = await call("screenshot", { window: form.id, marks: true });
        expect(shot.isError).toBe(false);
        const legend = text(shot);
        expect(legend).toMatch(new RegExp(`\\nMarked \\d+ controls of the window \\[\\S+\\] "${FORM}"`));
        expect(firstMarkPixels(shot)).toBeGreaterThan(20);

        const clicked = await call("input", { action: "left_click", element: refFor(legend, "Name") });
        expect(clicked.isError, text(clicked)).toBe(false);
        expect((await call("input", { action: "type", text: "Ada" })).isError).toBe(false);
        const set = await call("ui_act", { element: refFor(legend, "Email"), action: "set_value", value: "ada@example.com" });
        expect(set.isError, text(set)).toBe(false);
        expect(text(set)).toMatch(/^Set the \S+(?: \S+)? "Email" to 15 characters/);

        // GTK accepts the form when a field is activated; where set_value did not, OK is pressed by its ref.
        const desk = await agentDesktop();
        if ((await desk.screen.windows()).some((window) => window.id === form.id)) {
            const pressed = await call("ui_act", { element: refFor(legend, "OK"), action: "invoke" });
            expect(pressed.isError, text(pressed)).toBe(false);
        }
        const answer = await until("the form writing its answer", async () => (existsSync(out) && readFileSync(out, "utf8").trim() !== "" ? readFileSync(out, "utf8") : undefined));
        expect(answer.split("|").slice(0, 2)).toEqual(["Ada", "ada@example.com"]);
        // A GTK program starting, an accessibility read, and three actions each awaiting their confirming screenshot.
    }, 60_000);
});

const PAGE = `<!doctype html><title>Signup page</title><body style="font:16px sans-serif;margin:40px">
<label>Name <input id="name" aria-label="Name"></label><br><br>
<label>Email <input id="email" aria-label="Email"></label><br><br>
<button onclick="document.title='Sent '+document.getElementById('name').value+' '+document.getElementById('email').value">Send</button>
</body>`;

describe.skipIf(!chromium.runs)(chromium.title("a page in Chromium on the sandbox's desktop, by its controls"), () => {
    test("the page's fields and button are marked, and a click, typing, set_value and invoke reach the page", async () => {
        const page = join(work, "page.html");
        writeFileSync(page, PAGE);
        const launched = await call("open", {
            command: `${chromiumPath ?? ""} --no-sandbox --no-first-run --force-renderer-accessibility --user-data-dir=${join(work, "profile")} --window-position=60,40 --window-size=900,640 file://${page}`,
        });
        expect(launched.isError).toBe(false);
        const browser = await windowTitled("Signup page");
        // Chromium builds its accessibility tree once asked, so the page's controls may take a second look.
        const legend = await until("the page's Send button being marked", async () => {
            const marked = text(await call("screenshot", { window: browser.id, marks: true }));
            return marked.includes('"Send"') ? marked : undefined;
        }, 20_000);
        expect(legend).toMatch(/ "Name"(?: = "")? ref=/);

        expect((await call("input", { action: "left_click", element: refFor(legend, "Name") })).isError).toBe(false);
        expect((await call("input", { action: "type", text: "Ada" })).isError).toBe(false);
        expect((await call("ui_act", { element: refFor(legend, "Email"), action: "set_value", value: "ada@example.com" })).isError).toBe(false);
        expect((await call("ui_act", { element: refFor(legend, "Send"), action: "invoke" })).isError).toBe(false);
        const sent = await until("the page's title saying what was sent", async () => {
            const listing = text(await call("list_windows"));
            return listing.includes("Sent Ada ada@example.com") ? listing : undefined;
        });
        expect(sent).toContain("Sent Ada ada@example.com");
        // Chromium starting with a fresh profile and building its accessibility tree on first ask, then four actions.
    }, 90_000);
});
