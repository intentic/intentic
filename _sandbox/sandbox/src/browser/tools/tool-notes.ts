import { z } from "zod";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { McpToolSchema } from "./browser-router.js";
import { browserOutputDir } from "../cast/browser-artifacts.js";

// What the sandbox's browsers are, said in the tool descriptions a model reads before it calls them, where upstream's
// own words describe a browser on a developer's desk. Each note answers a mistake agents kept making (2026-11-03 audit
// of one game-building sandbox): reading SwiftShader frame times as the owner's GPU, writing Node into
// browser_run_code_unsafe, and opening a build over file://.

// Every browser here renders in software (sessions/rendering/software-rendering.ts), so a frame rate is the container's
// CPU, not a GPU. Said once, on browser_navigate, where every browsing starts: until 2026-12-19 it rode navigate,
// evaluate and screenshot on both browser servers, six copies of ~390 characters in every turn's tool list.
const SOFTWARE_NOTE =
    "Every browser here renders in software (SwiftShader WebGL; WebGPU only in `web`, the browser a call naming no " +
    "`account` acts in): no GPU, so frame rates, frame times, GPU names and auto-detected quality levels measured here " +
    "are this container's CPU, never the owner's hardware, and a heavy frame can take seconds.";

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
// true only while the coordinate tools were off. Where a screenshot lands (browser-artifacts.ts places every file a
// browser tool writes) is said here rather than in every turn's prompt (2026-12-04); `annotate` explains itself on its
// parameter (vision/annotated-screenshot.ts).
const SCREENSHOT_NOTE =
    `Saved under ${browserOutputDir(WORKSPACE_ROOT)}/ (a \`filename\` outside it keeps only its name there). At the default ` +
    '`scale: "css"` its pixels are the viewport\'s CSS pixels whatever the screen\'s pixel ratio, top-left 0,0, where ' +
    '`browser_mouse_click_xy` and the other `_xy` tools act (not so ' +
    'with `fullPage` or `scale: "device"`); if the image reaches you smaller than the size the answer states, scale a ' +
    "point up. Act by a snapshot ref whenever the element has one, since a ref follows it through layout shifts and " +
    "scrolling; coordinates are for what no snapshot names (a canvas or WebGL game, a map, a chart).";

// A page function's promise is awaited as long as it takes: an in-page wait with no deadline of its own holds the call.
// Said last in the description, where a hint moves behaviour most, and no longer in every turn's prompt (2026-12-04).
const EVALUATE_NOTE = "It waits as long as the page's function does: give any in-page wait (a promise, a poll, a waitFor) its own deadline.";

const COORDINATES_NOTE = "x,y are viewport CSS pixels, as browser_take_screenshot (default scale) or a snapshot's `boxes` show them.";

const NOTES = new Map<string, string>([
    ["browser_navigate", `${NAVIGATE_NOTE} ${SOFTWARE_NOTE}`],
    ["browser_take_screenshot", SCREENSHOT_NOTE],
    ["browser_evaluate", EVALUATE_NOTE],
    ["browser_run_code_unsafe", RUN_CODE_NOTE],
    ["browser_mouse_click_xy", COORDINATES_NOTE],
    ["browser_mouse_move_xy", COORDINATES_NOTE],
    ["browser_mouse_drag_xy", COORDINATES_NOTE],
]);

// Upstream sentences a note contradicts, cut before the note is added: a description saying both "you can't act on the
// screenshot" and "a point on it is where the mouse tools act" leaves a model to pick one.
const CONTRADICTED = new Map<string, RegExp>([["browser_take_screenshot", /\s*You can't perform actions based on the screenshot[^.]*\./u]]);

// Upstream's words for the parameters many tools share, said shorter: `element` and `target` ride eight tools each, and
// "used to obtain permission" describes a permission prompt this sandbox never shows (the router settles targets itself,
// element-targets.ts).
const SHARED_PARAMETERS = new Map<string, string>([
    ["element", "The element in a few words."],
    ["target", "A ref from the latest snapshot (e.g. e12), or a unique selector."],
]);

const DescribedSchema = z.looseObject({ description: z.string().min(1) });
const PropertySchema = z.looseObject({ description: z.string() });

type InputSchema = NonNullable<McpToolSchema["inputSchema"]>;

const ListOfObjectsSchema = z.looseObject({ items: z.looseObject({ properties: z.record(z.string(), z.unknown()) }) });

// One parameter, described in the shared words where it is one of SHARED_PARAMETERS, and a list of objects with each
// object's parameters so (browser_fill_form's `fields`).
const shortened = (key: string, property: unknown): unknown => {
    const list = ListOfObjectsSchema.safeParse(property);
    if (list.success) {
        const { items } = list.data;
        return { ...list.data, items: { ...items, properties: shortenedAll(items.properties) } };
    }
    const words = SHARED_PARAMETERS.get(key);
    const described = PropertySchema.safeParse(property);
    return words === undefined || !described.success ? property : { ...described.data, description: words };
};

const shortenedAll = (properties: Readonly<Record<string, unknown>>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(properties).map(([key, property]) => [key, shortened(key, property)]));

// One tool's input schema with the shared parameters described shorter and without `$schema`, a dialect URL every
// client already assumes (55 characters on each of 34 tools).
const compactInput = (input: InputSchema): InputSchema => {
    const { properties } = input;
    const kept: InputSchema = Object.fromEntries(Object.entries(input).filter(([key]) => key !== "$schema"));
    return properties === undefined ? kept : { ...kept, properties: shortenedAll(properties) };
};

/** The listed tools, each one a note answers with that note after upstream's description, less what the note contradicts,
 * and every input schema compacted (compactInput). */
export const withSandboxNotes = (tools: readonly McpToolSchema[]): McpToolSchema[] =>
    tools.map((tool) => {
        const compacted = tool.inputSchema === undefined ? tool : { ...tool, inputSchema: compactInput(tool.inputSchema) };
        const note = NOTES.get(tool.name);
        if (note === undefined) {
            return compacted;
        }
        const upstream = DescribedSchema.safeParse(tool).data?.description ?? "";
        const contradicted = CONTRADICTED.get(tool.name);
        const kept = contradicted === undefined ? upstream : upstream.replace(contradicted, "");
        return { ...compacted, description: kept === "" ? note : `${kept}\n\n${note}` };
    });

const FileNavigationSchema = z.looseObject({
    name: z.literal("browser_navigate"),
    arguments: z.looseObject({ url: z.string().regex(/^\s*file:/i) }),
});

/** Why a navigation to a file:// URL goes nowhere, said before any browser is started for it; undefined for any other call. */
export const fileUrlRefusal = (params: RpcMessage["params"]): string | undefined => {
    if (params?.["name"] !== "browser_navigate") {
        return undefined;
    }
    const parsed = FileNavigationSchema.safeParse(params);
    return parsed.success ? `${parsed.data.arguments.url}: ${NAVIGATE_NOTE}` : undefined;
};
