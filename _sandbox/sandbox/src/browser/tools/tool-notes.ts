import { z } from "zod";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { McpToolSchema } from "./browser-router.js";
import { browserOutputDir } from "../cast/browser-artifacts.js";

// What the sandbox's browsers are, said in the tool descriptions a model reads before it calls them, where upstream's
// own words describe a browser on a developer's desk. Each note answers a mistake agents kept making (2026-11-03 audit
// of one game-building sandbox): reading SwiftShader frame times as the owner's GPU, writing Node into
// browser_run_code_unsafe, and opening a build over file://.

// Every browser here renders in software (sessions/rendering/software-rendering.ts), so a frame rate is the container's CPU, not a GPU.
const SOFTWARE_NOTE =
    "This sandbox browser renders in software (SwiftShader: WebGL through ANGLE, and on the `web` browser WebGPU as a " +
    "SwiftShader fallback adapter; the signed-in browsers have no WebGPU). There is no GPU: frame rates, frame times, " +
    "GPU names and auto-detected quality levels measured here are the container's CPU, never the owner's hardware, and " +
    "a heavy frame can take seconds.";

const RUN_CODE_NOTE =
    "`code` is an `async (page) => { ... }` function run in Playwright's process against its Page object, inside a VM " +
    "context: there is no require, import, process, fs or Buffer. For code inside the page use browser_evaluate; for " +
    "Node, use the shell.";

const NAVIGATE_NOTE =
    "file:// URLs are refused. Serve the directory over http instead (for example `python3 -m http.server 8000 --bind " +
    "127.0.0.1` run in it) and open http://localhost:8000/: WASM, module scripts and WebGPU need an http origin anyway.";

// The backends run with the `vision` capability (browser-tools.ts BROWSER_CAPS), and a screenshot taken at the default
// `scale: "css"` is the viewport in CSS pixels whatever the screen's pixel ratio: the space the mouse tools take, the
// snapshot's `boxes` are in, and Playwright's page.mouse acts in. Upstream says a screenshot cannot be acted on, which was
// true only while the coordinate tools were off.
const SCREENSHOT_NOTE =
    "A point read off this picture is where browser_mouse_click_xy, browser_mouse_move_xy and browser_mouse_drag_xy act: " +
    "at the default `scale: \"css\"` its pixels are the viewport's CSS pixels, top-left 0,0, whatever the screen's pixel " +
    "ratio (not so with `fullPage`, whose y runs down the whole page, or `scale: \"device\"`, which multiplies by the " +
    "ratio). The answer says the picture's size: if the image reaches you smaller, scale a point up to it. Act by ref " +
    "(browser_click and the rest, refs from browser_snapshot) whenever the element is in the snapshot: " +
    "a ref follows the element through layout shifts and scrolling, a coordinate does not. Coordinates are for what no " +
    "snapshot names: a canvas or WebGL game, a map, a chart, a custom-drawn widget, an element the snapshot misses. " +
    "`annotate: true` numbers every visible interactive element on the picture and lists each number's role, name, ref " +
    "and centre.";

// Where a screenshot lands (browser-artifacts.ts places every file a browser tool writes), said where it is taken rather
// than in every turn's prompt (2026-12-04).
const SAVED_NOTE = `It is saved under ${browserOutputDir(WORKSPACE_ROOT)}/ (a \`filename\` outside it keeps only its name there).`;

// A page function's promise is awaited as long as it takes: an in-page wait with no deadline of its own holds the call.
// Said last in the description, where a hint moves behaviour most, and no longer in every turn's prompt (2026-12-04).
const EVALUATE_NOTE = "It waits as long as the page's function does: give any in-page wait (a promise, a poll, a waitFor) its own deadline.";

const COORDINATES_NOTE =
    "Coordinates are the viewport's CSS pixels, top-left 0,0: read them off browser_take_screenshot (default scale) or " +
    "a browser_snapshot `[box=x,y,width,height]`. Prefer browser_click on a ref when the element is in the snapshot; " +
    "this is for a canvas, WebGL, a map or anything else no ref reaches.";

const NOTES = new Map<string, string>([
    ["browser_navigate", `${NAVIGATE_NOTE} ${SOFTWARE_NOTE}`],
    // Acting on the picture last: it is the hint that changes what a model does next.
    ["browser_take_screenshot", `${SOFTWARE_NOTE} ${SAVED_NOTE} ${SCREENSHOT_NOTE}`],
    ["browser_evaluate", `${SOFTWARE_NOTE} ${EVALUATE_NOTE}`],
    ["browser_run_code_unsafe", RUN_CODE_NOTE],
    ["browser_mouse_click_xy", COORDINATES_NOTE],
    ["browser_mouse_move_xy", COORDINATES_NOTE],
    ["browser_mouse_drag_xy", COORDINATES_NOTE],
]);

// Upstream sentences a note contradicts, cut before the note is added: a description saying both "you can't act on the
// screenshot" and "a point on it is where the mouse tools act" leaves a model to pick one.
const CONTRADICTED = new Map<string, RegExp>([["browser_take_screenshot", /\s*You can't perform actions based on the screenshot[^.]*\./u]]);

const DescribedSchema = z.looseObject({ description: z.string().min(1) });

/** The listed tools, each one a note answers with that note after upstream's description, less what the note contradicts. */
export const withSandboxNotes = (tools: readonly McpToolSchema[]): McpToolSchema[] =>
    tools.map((tool) => {
        const note = NOTES.get(tool.name);
        if (note === undefined) {
            return tool;
        }
        const upstream = DescribedSchema.safeParse(tool).data?.description ?? "";
        const contradicted = CONTRADICTED.get(tool.name);
        const kept = contradicted === undefined ? upstream : upstream.replace(contradicted, "");
        return { ...tool, description: kept === "" ? note : `${kept}\n\n${note}` };
    });

const FileNavigationSchema = z.looseObject({
    name: z.literal("browser_navigate"),
    arguments: z.looseObject({ url: z.string().regex(/^\s*file:/i) }),
});

/** Why a navigation to a file:// URL goes nowhere, said before any browser is started for it; undefined for any other call. */
export const fileUrlRefusal = (params: RpcMessage["params"]): string | undefined => {
    const parsed = FileNavigationSchema.safeParse(params);
    return parsed.success ? `${parsed.data.arguments.url}: ${NAVIGATE_NOTE}` : undefined;
};
