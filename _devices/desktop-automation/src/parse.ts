import { parseJsonOr } from "@intentic/base/json";
import { isRecord } from "@intentic/base/escape";
import { z } from "zod";
import {
    type DisplayInfo,
    DesktopError,
    type ElementAction,
    type ElementTree,
    type Point,
    type Rect,
    type SessionState,
    type UiElement,
    type WindowInfo,
} from "./types.js";

// Turns platform window-lister output (wmctrl/PowerShell text or JSON) into WindowInfo, and writes the one
// sentence that gets built from such a read rather than from a list. Pure functions, testable without a desktop.

// wmctrl -lGpx columns: nine fields, then the title is everything remaining on the line. `app` is the Class half of
// `instance.Class` (appClassOf). The class column may hold spaces inside parentheses: Chromium started with
// --user-data-dir names its instance `chromium-browser (/tmp/profile)`, which split on spaces read the host as part of
// the title and the app as `chromium-browser (/tmp/profile)` cut short (2026-11-30).
//
// The seven leading columns are one regex (each a run of non-space then of space, so it cannot backtrack); the class
// column is walked by hand, because a regex for "words and parenthesised groups, with spaces only before a group" is
// ambiguous and took polynomial time on a long crafted title (CodeQL js/polynomial-redos, 2026-12-03).
// The Class half of wmctrl's `instance.Class`. Either half may hold dots: Wine names a window's instance and class
// after its program (`7zfm.exe.7zFM.exe`), where the part after the last dot is `exe`, the same for every Windows
// program (2026-12-10). So where the two halves read the same but for case, as Wine's always do, the class is the
// right one; otherwise it is the part after the last dot, as every other program's (`code.Code`, `Navigator.firefox`).
export const appClassOf = (wmClass: string): string => {
    for (let at = wmClass.indexOf("."); at > 0; at = wmClass.indexOf(".", at + 1)) {
        const instance = wmClass.slice(0, at);
        const name = wmClass.slice(at + 1);
        if (name !== "" && instance.toLowerCase() === name.toLowerCase()) {
            return name;
        }
    }
    return wmClass.includes(".") ? (wmClass.split(".").pop() ?? wmClass) : wmClass;
};

const WMCTRL_HEAD = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+/;
const SPACE = /\s/;

// Where the class column ends in `rest`: at the first space outside parentheses that a parenthesised group does not
// follow, or at a `(` that never closes.
const classEnd = (rest: string): number => {
    let at = 0;
    while (at < rest.length) {
        const char = rest[at]!;
        if (char === "(") {
            const close = rest.indexOf(")", at);
            if (close === -1) {
                return at;
            }
            at = close + 1;
        } else if (SPACE.test(char)) {
            let next = at;
            while (next < rest.length && SPACE.test(rest[next]!)) {
                next += 1;
            }
            if (rest[next] !== "(" || !rest.includes(")", next)) {
                return at;
            }
            at = next;
        } else {
            at += 1;
        }
    }
    return at;
};

// The class, host and title of what follows the seven leading columns; undefined when the host is missing.
const wmctrlTail = (rest: string): { readonly wmClass: string; readonly title: string } | undefined => {
    const end = classEnd(rest);
    const after = rest.slice(end);
    if (end === 0 || !SPACE.test(after[0] ?? "")) {
        return undefined;
    }
    const hostAndTitle = after.trimStart();
    if (hostAndTitle === "") {
        return undefined;
    }
    const hostEnd = hostAndTitle.search(SPACE);
    return { wmClass: rest.slice(0, end), title: hostEnd === -1 ? "" : hostAndTitle.slice(hostEnd) };
};

export const parseWmctrl = (output: string, focusedId?: string): WindowInfo[] =>
    output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .flatMap((line) => {
            // Matched rather than split-and-rejoined: padded columns cannot be rejoined and titles often contain spaces.
            const head = WMCTRL_HEAD.exec(line);
            const tail = head === null ? undefined : wmctrlTail(line.slice(head[0].length));
            if (head === null || tail === undefined) {
                return [];
            }
            const [, id, , pidColumn, x, y, width, height] = head;
            const { wmClass, title: rawTitle } = tail;
            if (id === undefined) {
                return [];
            }
            const title = rawTitle.trim();
            const app = appClassOf(wmClass);
            // The window's own _NET_WM_PID; wmctrl prints 0 for a window that names no process (an old Xt program).
            const pid = Number(pidColumn);
            const window: WindowInfo = {
                id,
                title,
                app,
                bounds: { x: Number(x), y: Number(y), width: Number(width), height: Number(height) },
                // wmctrl ids are hex, xdotool ids are decimal; compared as numbers so both spellings match.
                focused: focusedId !== undefined && Number(id) === Number(focusedId),
            };
            return [Number.isInteger(pid) && pid > 0 ? { ...window, pid } : window];
        });

interface SwayNode {
    readonly id?: number;
    readonly type?: string;
    readonly name?: string | null;
    readonly app_id?: string | null;
    readonly window_properties?: { readonly class?: string };
    readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    readonly focused?: boolean;
    readonly nodes?: readonly SwayNode[];
    readonly floating_nodes?: readonly SwayNode[];
}

// get_tree is a nested tree; a window is a leaf with a name and geometry, everything above is scaffolding. Recurses
// since depth varies and floating windows are a separate child list.
const walkSwayNode = (node: SwayNode): WindowInfo[] => {
    const children = [...(node.nodes ?? []), ...(node.floating_nodes ?? [])];
    const descendants = children.flatMap(walkSwayNode);
    const name = node.name ?? "";
    const app = node.app_id ?? node.window_properties?.class ?? "";
    // A container with children is a split, not a window, regardless of its name, and a workspace with none is an empty one.
    if (children.length > 0 || node.type === "workspace" || node.type === "output" || name === "" || node.rect === undefined || node.id === undefined) {
        return descendants;
    }
    return [
        {
            id: String(node.id),
            title: name,
            app: app === "" ? "unknown" : app,
            bounds: { x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height },
            focused: node.focused === true,
        },
        ...descendants,
    ];
};

// A lister that answered something other than its JSON has not said the desktop is empty, so it is not read as that.
const listedJson = (json: string, lister: string): unknown => {
    try {
        return JSON.parse(json);
    } catch {
        const said = json.trim().slice(0, 200);
        throw new DesktopError(`${lister} answered something that is not a window list: ${said === "" ? "nothing" : said}`);
    }
};

export const parseSwayTree = (json: string): WindowInfo[] => walkSwayNode(listedJson(json, "sway") as SwayNode);

// ConvertTo-Json emits a bare object for one item, an array otherwise; both shapes are accepted here instead of
// relying on -AsArray (PowerShell 7 only).
export const parseWindowsJson = (json: string): WindowInfo[] => {
    const parsed = listedJson(json, "PowerShell");
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.flatMap((row) => {
        const record = row as Record<string, unknown>;
        const id = record["id"];
        if (typeof id !== "string" || id === "" || id === "0") {
            return [];
        }
        return [
            {
                id,
                title: String(record["title"] ?? ""),
                app: String(record["app"] ?? "unknown"),
                bounds: {
                    x: Number(record["x"] ?? 0),
                    y: Number(record["y"] ?? 0),
                    width: Number(record["width"] ?? 0),
                    height: Number(record["height"] ?? 0),
                },
                focused: record["focused"] === true,
                ...(typeof record["pid"] === "number" && record["pid"] > 0 ? { pid: record["pid"] } : {}),
            },
        ];
    });
};

// Undefined rather than a hopeful default when the output is not the shape asked for: "nothing holds the
// foreground" is an observation about the desktop, and a read that failed has not made one. A caller that
// cannot tell the two apart reports an unreadable machine as an idle one.
export const parseSessionJson = (json: string): SessionState | undefined => {
    const record = parseJsonOr(json, undefined);
    if (!isRecord(record) || typeof record["locked"] !== "boolean") {
        return undefined;
    }
    const id = String(record["id"] ?? "");
    // A zero handle is GetForegroundWindow's own "nobody", not a window to go looking for.
    const foreground = id === "" || id === "0" ? undefined : { id, title: String(record["title"] ?? ""), app: String(record["app"] ?? "unknown") };
    return { locked: record["locked"], foreground };
};

const heldBy = (foreground: NonNullable<SessionState["foreground"]>): string =>
    foreground.title === "" ? `an untitled window [${foreground.app}]` : `"${foreground.title}" [${foreground.app}]`;

// What to say when focus was refused. The old wording listed every cause it might have been ("a UAC prompt, a
// full-screen app, or a locked session") on every refusal, which reads as a diagnosis and is a guess — and it
// sent a release investigation looking at the app for a machine whose session was locked. Each branch here is
// something the machine was asked; `undefined` is the only one that admits to not knowing.
export const focusRefusal = (id: string, attempts: number, state: SessionState | undefined): string => {
    const cause =
        state === undefined
            ? `nothing here could read which window has it`
            : state.locked
              ? `Windows is drawing its sign-in screen over this session (LogonUI is running), so the keyboard is on a desktop no ordinary process can reach — somebody has to sign in on that machine`
              : state.foreground === undefined
                ? `nothing holds the foreground: the window is gone, or it belongs to another desktop`
                : `${heldBy(state.foreground)} holds it and would not let go (a UAC prompt, a full-screen app, or a lock screen still up)`;
    return `Windows would not give window ${id} the keyboard after ${attempts} attempts: ${cause}.`;
};

// (2026-11-24) A window id is one of the spellings the window lists hand out, and nothing else: an HWND (Windows) and a
// sway container id are decimal, an X window id is hex as wmctrl lists it or decimal as xdotool does, and cua-driver's
// is `pid:window`. Every backend's focus puts the id into a command of some kind (a PowerShell script, a sway command
// line, xdotool's arguments), and Windows' interpolated it into a double-quoted string where `$(…)` runs, so a caller
// refuses anything else before a backend sees it, and each backend checks its own spelling again.
const WINDOW_ID = /^(?:-?\d{1,20}|0x[0-9a-f]{1,16}|\d{1,10}:\d{1,20})$/i;

export const isWindowId = (id: string): boolean => WINDOW_ID.test(id);

// Whether a launch target should be opened (a URL, or an existing path) rather than run as a command; picks between
// xdg-open/Start-Process and spawning it directly.
export const looksLikeUrl = (target: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(target) || /^(www\.|mailto:)/i.test(target);

// A number the lister actually measured; anything else is not a coordinate.
const measured = z.number().refine(Number.isFinite);

// What a lister answered, read as `schema`, or the sentence saying it answered something else: a lister that printed
// an error has not said the desktop is empty.
const jsonFrom = <Schema extends z.ZodType>(json: string, schema: Schema, lister: string, what: string): z.output<Schema> => {
    const said = json.trim().slice(0, 200);
    const refuse = (): never => {
        throw new DesktopError(`${lister} answered something that is not ${what}: ${said === "" ? "nothing" : said}`);
    };
    let parsed: z.ZodSafeParseResult<z.output<Schema>>;
    try {
        parsed = schema.safeParse(JSON.parse(json));
    } catch {
        return refuse();
    }
    return parsed.success ? parsed.data : refuse();
};

// Each row that reads as `row`; the rest are dropped rather than guessed at.
const rowsOf = <Row extends z.ZodType>(row: Row) =>
    z.array(z.unknown()).transform((rows) =>
        rows.flatMap((candidate) => {
            const parsed = row.safeParse(candidate);
            return parsed.success ? [parsed.data] : [];
        }),
    );

// ConvertTo-Json writes one item as a bare object and several as an array; both are a list here.
const psListOf = <Row extends z.ZodType>(row: Row) =>
    z.union([z.array(z.unknown()), z.unknown().transform((one) => [one])]).pipe(rowsOf(row));

const DisplayRowSchema = z.object({
    name: z.string().catch(""),
    primary: z.boolean().catch(false),
    x: measured,
    y: measured,
    width: measured.refine((width) => width > 0),
    height: measured.refine((height) => height > 0),
});

// Screen.AllScreens as screen.ts's script writes it; a row missing its geometry is dropped rather than guessed.
export const parseDisplaysJson = (json: string): DisplayInfo[] =>
    jsonFrom(json, psListOf(DisplayRowSchema), "PowerShell", "a display list").map((row) => ({
        name: row.name,
        primary: row.primary,
        bounds: { x: row.x, y: row.y, width: row.width, height: row.height },
    }));

// `xrandr --listactivemonitors`: " 0: +*DP-1 2560/597x1440/336+0+0  DP-1", the star marking the primary.
export const parseXrandrMonitors = (output: string): DisplayInfo[] =>
    output.split(/\r?\n/).flatMap((line) => {
        const fields = /^\s*\d+:\s+\+?(\*)?(\S+)\s+(\d+)\/\d+x(\d+)\/\d+\+(-?\d+)\+(-?\d+)/.exec(line);
        if (fields === null) {
            return [];
        }
        const [, star, name, width, height, x, y] = fields;
        return [{ name: name ?? "", primary: star === "*", bounds: { x: Number(x), y: Number(y), width: Number(width), height: Number(height) } }];
    });

const SwayOutputSchema = z.object({
    name: z.string().catch(""),
    active: z.boolean().catch(true),
    rect: z.object({ x: measured, y: measured, width: measured, height: measured }).optional().catch(undefined),
    transform: z.string().catch("normal"),
    current_mode: z.object({ width: measured, height: measured }).optional().catch(undefined),
});

/** Sway's screens as one picture of them all. */
export interface SwayLayout {
    /** Each screen that is on, in pixels of the picture. */
    readonly displays: readonly DisplayInfo[];
    /** The picture's top-left corner in sway's own layout, and how many of its pixels one unit of that layout is. */
    readonly origin: Point;
    readonly scale: number;
    readonly width: number;
    readonly height: number;
}

// `get_outputs`. The picture is grim's of the whole layout: as many pixels to a unit as the densest screen draws for one,
// so a plain screen beside a scaled one is enlarged in it. Read off each mode, which is what grim measures; sway's own
// `scale` is what the layout was rounded from.
export const parseSwayLayout = (json: string): SwayLayout => {
    const screens = jsonFrom(json, rowsOf(SwayOutputSchema), "sway", "an output list").flatMap(({ name, active, rect, transform, current_mode: mode }) => {
        if (!active || rect === undefined || rect.width <= 0 || rect.height <= 0) {
            return [];
        }
        const across = /(?:^|-)(?:90|270)$/.test(transform) ? mode?.height : mode?.width;
        return [{ name, rect, scale: across === undefined ? 1 : across / rect.width }];
    });
    const left = Math.min(...screens.map(({ rect }) => rect.x));
    const top = Math.min(...screens.map(({ rect }) => rect.y));
    const scale = Math.max(1, ...screens.map((screen) => screen.scale));
    const at = (value: number, from: number): number => Math.floor((value - from) * scale);
    return {
        displays: screens.map(({ name, rect }) => {
            const x = at(rect.x, left);
            const y = at(rect.y, top);
            // Sway has no primary output; the one at the layout's origin is taken as it.
            const primary = rect.x === 0 && rect.y === 0;
            return { name, primary, bounds: { x, y, width: at(rect.x + rect.width, left) - x, height: at(rect.y + rect.height, top) - y } };
        }),
        origin: { x: left, y: top },
        scale,
        width: at(Math.max(...screens.map(({ rect }) => rect.x + rect.width)), left),
        height: at(Math.max(...screens.map(({ rect }) => rect.y + rect.height)), top),
    };
};

const SwayCommandAnswerSchema = z.object({ success: z.boolean(), error: z.string().optional().catch(undefined) });

/** Why sway refused one of the commands it was given, or undefined where it ran them all. */
export const parseSwayCommandAnswers = (json: string): string | undefined => {
    const refused = jsonFrom(json, z.array(SwayCommandAnswerSchema), "sway", "an answer to a command").find((answer) => !answer.success);
    return refused === undefined ? undefined : (refused.error ?? "it gave no reason");
};

// "ControlType.CheckBox" to "check box": the programmatic name rather than the localized one, which on a Polish
// Windows reads "pole wyboru" and would make one machine's roles another's mystery.
export const roleOf = (programmatic: string): string =>
    programmatic
        .replace(/^ControlType\./, "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase();

type RawJson = string | number | boolean | null | readonly RawJson[] | RawJsonObject;
interface RawJsonObject {
    readonly [key: string]: RawJson | undefined;
}

const isJsonString = (value: RawJson | undefined): value is string => typeof value === "string";
const isJsonNumber = (value: RawJson | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const isJsonBoolean = (value: RawJson | undefined): value is boolean => typeof value === "boolean";
const isJsonObject = (value: RawJson | undefined): value is RawJsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isJsonArray = (value: RawJson | undefined): value is readonly RawJson[] => Array.isArray(value);

// One element as elements-windows.ts's helper writes it, parsed directly without per-row Zod dispatch across 2,500+
// controls while preserving identical defaults and dropping rows without a valid id.
const finiteNumber = (value: RawJson | undefined): number | undefined => (isJsonNumber(value) ? value : undefined);

const parseUiElementRow = (raw: RawJson | undefined): UiElement | undefined => {
    if (!isJsonObject(raw)) {
        return undefined;
    }
    const id = raw["id"];
    if (!isJsonString(id) || id.length === 0) {
        return undefined;
    }
    const shown = raw["offscreen"] !== true;
    const actions: ElementAction[] = [];
    if (raw["invoke"] === true) {
        actions.push("invoke");
    }
    if (raw["settable"] === true) {
        actions.push("set_value");
    }
    if (raw["toggle"] === true) {
        actions.push("toggle");
    }
    if (raw["select"] === true) {
        actions.push("select");
    }
    if (raw["expand"] === true) {
        actions.push("expand", "collapse");
    }
    if (raw["focusable"] === true) {
        actions.push("focus");
    }
    const rawType = raw["type"];
    const rawName = raw["name"];
    const rawValue = raw["value"];
    const rawEnabled = raw["enabled"];
    return {
        id,
        role: roleOf(isJsonString(rawType) ? rawType : ""),
        name: isJsonString(rawName) ? rawName : "",
        value: isJsonString(rawValue) ? rawValue : undefined,
        bounds: {
            x: finiteNumber(raw["x"]) ?? 0,
            y: finiteNumber(raw["y"]) ?? 0,
            width: shown ? (finiteNumber(raw["width"]) ?? 0) : 0,
            height: shown ? (finiteNumber(raw["height"]) ?? 0) : 0,
        },
        enabled: isJsonBoolean(rawEnabled) ? rawEnabled : true,
        focused: raw["focused"] === true,
        actions,
        depth: finiteNumber(raw["depth"]) ?? 0,
    };
};

const parseUiaJson = (json: string, what: string): RawJson => {
    try {
        // SAFETY: JSON.parse returns only valid JSON primitives, arrays, or objects.
        return JSON.parse(json) as RawJson;
    } catch {
        const said = json.trim().slice(0, 200);
        throw new DesktopError(`UI Automation answered something that is not ${what}: ${said === "" ? "nothing" : said}`);
    }
};

export const parseElementJson = (json: string): UiElement | undefined => {
    const parsed = parseUiaJson(json, "an element");
    const rows = isJsonArray(parsed) ? parsed : [parsed];
    for (let i = 0; i < rows.length; i += 1) {
        const element = parseUiElementRow(rows[i]);
        if (element !== undefined) {
            return element;
        }
    }
    return undefined;
};

export const parseElementTreeJson = (json: string): ElementTree => {
    const parsed = parseUiaJson(json, "an element tree");
    if (!isJsonObject(parsed) || !isJsonObject(parsed["window"])) {
        const said = json.trim().slice(0, 200);
        throw new DesktopError(`UI Automation answered something that is not an element tree: ${said === "" ? "nothing" : said}`);
    }
    const win = parsed["window"];
    const rawEls = parsed["elements"];
    const rawElements = isJsonArray(rawEls) ? rawEls : [];
    const elements: UiElement[] = [];
    for (let i = 0; i < rawElements.length; i += 1) {
        const element = parseUiElementRow(rawElements[i]);
        if (element !== undefined) {
            elements.push(element);
        }
    }
    const winId = win["id"];
    const winTitle = win["title"];
    const winApp = win["app"];
    return {
        window: {
            id: isJsonString(winId) ? winId : "",
            title: isJsonString(winTitle) ? winTitle : "",
            app: isJsonString(winApp) ? winApp : "",
        },
        elements,
        truncated: parsed["truncated"] === true,
    };
};

// `xwininfo -root -tree`: every window's size and its ABSOLUTE top-left, keyed by its id as a number (wmctrl spells
// ids zero-padded, xwininfo not). The line ends "71x68+1+18  +605+389": size, place in its parent, place on screen.
export const parseXwininfoTree = (output: string): Map<number, Rect> =>
    new Map(
        output.split(/\r?\n/).flatMap((line): [number, Rect][] => {
            const fields = /^\s*(0x[0-9a-f]+)\s.*\s(\d+)x(\d+)[+-]-?\d+[+-]-?\d+\s+\+?(-?\d+)\+?(-?\d+)\s*$/i.exec(line);
            if (fields === null) {
                return [];
            }
            const [, id, width, height, x, y] = fields;
            return [[Number(id), { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }]];
        }),
    );

// wmctrl's geometry under a reparenting window manager counts the frame's offset twice (openbox: 18 px too low, one
// too far right), so a capture of "the window" cut off its top and showed what lay below it. Where xwininfo answers,
// each window takes its exact on-screen rectangle from there instead.
export const withAbsoluteBounds = (windows: readonly WindowInfo[], tree: ReadonlyMap<number, Rect>): WindowInfo[] =>
    windows.map((window) => {
        const exact = tree.get(Number(window.id));
        return exact === undefined ? window : { ...window, bounds: exact };
    });
