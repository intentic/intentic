import { z } from "zod";
import { opt } from "../src/opt.js";
import type { RoutedAnswer } from "./browser-bench-router.js";
import type { FixtureSite } from "./browser-fixture-site.js";

// A reference solution for each fixture task: the calls a competent agent makes with the browser tools, played without
// a model so what the tools answer can be measured on its own (browser-cost.ts). Scripts never call a tool by name:
// they ask a Toolset to look, click or type, and the toolset says which tool and arguments do that. `today` is the
// tool surface as it ships now; a toolset that uses newer tools or options (a coordinate click, a narrower snapshot)
// is one more entry in TOOLSETS, and every script runs on it unchanged.

type Args = Readonly<Record<string, z.core.util.JSONType>>;

/** One tool call, recorded by whoever plays the script. */
export type CallTool = (tool: string, args: Args) => Promise<RoutedAnswer>;

export interface FormField {
    readonly ref: string;
    readonly name: string;
    readonly value: string;
}

/** What a script can do in the browser; each toolset maps these onto real tool calls. */
export interface Toolset {
    readonly open: (url: string) => Promise<RoutedAnswer>;
    // The page's structure, with element refs: the text a script reads refs from.
    readonly look: () => Promise<string>;
    // The page's pixels, as the model would see them.
    readonly see: () => Promise<RoutedAnswer>;
    // Lines of the page's structure that hold `text`, with their refs.
    readonly find: (text: string) => Promise<string>;
    readonly click: (ref: string, element: string) => Promise<RoutedAnswer>;
    // A click at viewport pixels, for what has no element to name (a canvas).
    readonly clickAt: (x: number, y: number) => Promise<RoutedAnswer>;
    readonly type: (ref: string, element: string, text: string, submit?: boolean) => Promise<RoutedAnswer>;
    readonly fillForm: (fields: readonly FormField[]) => Promise<RoutedAnswer>;
    readonly key: (key: string) => Promise<RoutedAnswer>;
    // Scrolls the page by `dy` pixels with the mouse wheel.
    readonly scroll: (dy: number) => Promise<RoutedAnswer>;
    // A page function's JSON result.
    readonly evaluate: (fn: string) => Promise<string>;
    readonly selectTab: (index: number) => Promise<RoutedAnswer>;
    readonly upload: (paths: readonly string[]) => Promise<RoutedAnswer>;
}

/** The text under a `### Result` heading, up to the next heading. */
const resultOf = (text: string): string => /### Result\n([\s\S]*?)(?:\n### |$)/.exec(text)?.[1]?.trim() ?? "";

/** The snapshot an answer carries inline (a yaml fence), or the answer's text when it carries none. */
const snapshotOf = (text: string): string => /```yaml\n([\s\S]*?)```/.exec(text)?.[1] ?? text;

const expect = (ok: boolean, what: string): void => {
    if (!ok) {
        throw new Error(what);
    }
};

// The tools as they ship now (@playwright/mcp 0.0.83 behind the sandbox router).
const todayToolset = (call: CallTool): Toolset => ({
    open: (url) => call("browser_navigate", { url }),
    look: async () => snapshotOf((await call("browser_snapshot", {})).text),
    see: () => call("browser_take_screenshot", {}),
    find: async (text) => (await call("browser_find", { text })).text,
    click: (ref, element) => call("browser_click", { target: ref, element }),
    // No coordinate tool ships yet: the mouse is reached through Playwright code.
    clickAt: (x, y) => call("browser_run_code_unsafe", { code: `async (page) => { await page.mouse.click(${x}, ${y}); }` }),
    type: (ref, element, text, submit) => call("browser_type", { target: ref, element, text, ...opt("submit", submit) }),
    fillForm: (fields) => call("browser_fill_form", { fields: fields.map((field) => ({ target: field.ref, name: field.name, type: "textbox", value: field.value })) }),
    key: (key) => call("browser_press_key", { key }),
    // No scroll tool ships, and `End` through browser_press_key does not move a page whose window has no keyboard focus
    // (the headed `web` browser on its display): the wheel is reached through Playwright code.
    scroll: (dy) => call("browser_run_code_unsafe", { code: `async (page) => { await page.mouse.wheel(0, ${dy}); await page.waitForTimeout(400); }` }),
    evaluate: async (fn) => resultOf((await call("browser_evaluate", { function: fn })).text),
    selectTab: (index) => call("browser_tabs", { action: "select", index }),
    upload: (paths) => call("browser_file_upload", { paths: [...paths] }),
});

export const TOOLSETS = { today: todayToolset } as const satisfies Readonly<Record<string, (call: CallTool) => Toolset>>;
export type ToolsetName = keyof typeof TOOLSETS;

const escape = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The ref of the element a snapshot names with this role and accessible name. */
const refOf = (snapshot: string, role: string, name: string): string => {
    // A snapshot quotes an accessible name as JSON does.
    const quoted = escape(JSON.stringify(name));
    const ref = new RegExp(`- ${escape(role)} ${quoted}[^\\n]*?\\[ref=(\\w+)\\]`).exec(snapshot)?.[1];
    expect(ref !== undefined, `no ${role} "${name}" in the snapshot`);
    return ref ?? "";
};

/** The ref of the first line holding `text`, or of the nearest element above it when the line is bare text. */
const refNear = (snapshot: string, text: string): string => {
    const lines = snapshot.split("\n");
    const at = lines.findIndex((line) => line.includes(text));
    const ref = lines
        .slice(0, at + 1)
        .toReversed()
        .map((line) => /\[ref=(\w+)\]/.exec(line)?.[1])
        .find((each) => each !== undefined);
    expect(at !== -1 && ref !== undefined, `nothing holding "${text}" in the snapshot`);
    return ref ?? "";
};

export interface ScriptContext {
    readonly act: Toolset;
    readonly site: FixtureSite;
}

export type ReferenceScript = (context: ScriptContext) => Promise<void>;

// Where the red circle's own colour sits on the canvas, as viewport pixels: the script's stand-in for the model reading
// the target off the screenshot it just took.
const FIND_RED_CIRCLE = `() => {
    const canvas = document.querySelector("canvas");
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let sx = 0, sy = 0, n = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 224 && pixels[i + 1] === 49 && pixels[i + 2] === 49) { const p = i / 4; sx += p % canvas.width; sy += Math.floor(p / canvas.width); n += 1; }
    }
    const box = canvas.getBoundingClientRect();
    return { x: Math.round(box.left + sx / n), y: Math.round(box.top + sy / n) };
}`;

const MAX_SCROLLS = 20;

const PointSchema = z.object({ x: z.number(), y: z.number() });

export const REFERENCE_SCRIPTS = {
    login: async ({ act, site }) => {
        await act.open(site.url("login"));
        const page = await act.look();
        await act.fillForm([
            { ref: refOf(page, "textbox", "Username"), name: "Username", value: "ada" },
            { ref: refOf(page, "textbox", "Password"), name: "Password", value: "analytical-engine-1843" },
        ]);
        await act.click(refOf(page, "button", "Sign in"), "Sign in");
    },
    covered: async ({ act, site }) => {
        await act.open(site.url("covered"));
        const page = await act.look();
        await act.click(refOf(page, "button", "Accept all"), "Accept all cookies");
        await act.click(refOf(page, "button", "Download report"), "Download report");
    },
    canvas: async ({ act, site }) => {
        await act.open(site.url("canvas"));
        await act.see();
        const at = PointSchema.parse(JSON.parse(await act.evaluate(FIND_RED_CIRCLE)));
        await act.clickAt(at.x, at.y);
    },
    "long-page": async ({ act, site }) => {
        await act.open(site.url("long-page"));
        const fact = await act.find("door code is");
        const code = /door code is ([\w-]+)/.exec(fact)?.[1];
        expect(code !== undefined, "the door code is not in what find answered");
        const form = await act.find("Door code");
        await act.type(refOf(form, "textbox", "Door code"), "Door code", code ?? "", true);
    },
    iframe: async ({ act, site }) => {
        await act.open(site.url("iframe"));
        const page = await act.look();
        await act.fillForm([
            { ref: refOf(page, "textbox", "Full name"), name: "Full name", value: "Grace Hopper" },
            { ref: refOf(page, "textbox", "Email"), name: "Email", value: "grace@navy.mil" },
        ]);
        await act.click(refOf(page, "button", "Subscribe"), "Subscribe");
    },
    shadow: async ({ act, site }) => {
        await act.open(site.url("shadow"));
        const page = await act.look();
        await act.click(refOf(page, "switch", "Dark mode"), "Dark mode switch");
        await act.type(refOf(page, "spinbutton", "Font size"), "Font size", "18");
        await act.click(refOf(page, "button", "Save"), "Save");
    },
    combobox: async ({ act, site }) => {
        await act.open(site.url("combobox"));
        const page = await act.look();
        await act.type(refOf(page, "combobox", "Delivery city"), "Delivery city", "Wroc");
        const open = await act.look();
        await act.click(refOf(open, "option", "Wrocław"), "Wrocław");
        await act.click(refOf(open, "button", "Save"), "Save");
    },
    upload: async ({ act, site }) => {
        await act.open(site.url("upload"));
        const page = await act.look();
        await act.click(refNear(page, "choose a file"), "the invoice drop zone");
        await act.upload([site.urls.uploadFile]);
    },
    "new-tab": async ({ act, site }) => {
        await act.open(site.url("new-tab"));
        const page = await act.look();
        await act.click(refOf(page, "link", "Open the export page"), "Open the export page");
        await act.selectTab(1);
        const tab = await act.look();
        await act.click(refOf(tab, "button", "Confirm download"), "Confirm download");
    },
    "scroll-feed": async ({ act, site }) => {
        await act.open(site.url("scroll-feed"));
        for (let scrolls = 0; scrolls <= MAX_SCROLLS; scrolls += 1) {
            const found = await act.find("Archive order A-2741");
            if (/\[ref=\w+\]/.test(found) && found.includes("A-2741")) {
                await act.click(refOf(found, "button", "Archive order A-2741"), "Archive order A-2741");
                return;
            }
            await act.scroll(3000);
        }
        throw new Error(`order A-2741 never loaded in ${MAX_SCROLLS} scrolls`);
    },
    "date-picker": async ({ act, site }) => {
        await act.open(site.url("date-picker"));
        const page = await act.look();
        await act.click(refOf(page, "textbox", "Departure"), "Departure date");
        let picker = await act.look();
        for (let step = 0; step < 12 && !picker.includes("March 2027"); step += 1) {
            await act.click(refOf(picker, "button", "Next month"), "Next month");
            picker = await act.look();
        }
        await act.click(refOf(picker, "button", "14"), "14 March 2027");
        await act.click(refOf(picker, "button", "Book"), "Book");
    },
} as const satisfies Readonly<Record<string, ReferenceScript>>;
