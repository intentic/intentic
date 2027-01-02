import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CALL_TIMEOUT_MS, type CuaClient, CuaToolError, imageOf, length, structured, type ToolArgs, type ToolResult } from "./cua-client.js";
import { isTextId, misattributed, parseCuaElements } from "./cua-elements.js";
import { CUA_DRIVER_MAC_APP, intenticCuaDriverPath } from "./cua-pin.js";
import { type Modifier, parseChord } from "../keys.js";
import { looksLikeUrl } from "../parse.js";
import { notchesOf } from "../pointer-acts.js";
import { environment } from "../run.js";
import { type Desktop, DesktopError, type DisplayInfo, type ElementAction, type ElementTree, type MouseButton, type Point, type ScreenFrame, type ScrollDirection, type UiElement, type WindowInfo } from "../types.js";

/* cua-driver (github.com/trycua/cua, the Rust cua-driver-rs), driven over its own MCP server on stdio (cua-client.ts),
   as a Desktop. It is what macOS gets at all (this package has no native input there), and what gives Linux an
   accessibility tree: the driver walks AX on macOS, UI Automation on Windows and AT-SPI on Linux, behind one tool
   surface. An external program, never a module loaded into this process: the single-file binary stays free of native
   code. Intentic pins one release (cua-pin.ts): the sandbox image carries it, `intentic-machine cua-driver install`
   puts it on a device.

   Everything here acts on the primary display, in the pixels of `get_desktop_state`'s screenshot (the driver maps
   them to its platform's own space, Retina points included). Elements are the driver's per-snapshot tokens: a token
   is stale once the same window is read again, so a listing is kept here and pointed at until the next one.

   Measured against cua-driver-rs 0.69.0 on Linux/X11 (the sandbox desktop: Xvfb, openbox, AT-SPI 2.56, 2026-11-30)
   with GTK 3 and 4, Chromium 156, Electron 45 and Qt 6.8 windows. macOS is untested. */

// The tree walk's own budget, inside the call's: the driver's default (1 s, 2 s on a window's first read) is short for
// a big Chromium window on a loaded machine. Past it the driver answers the part it walked, marked incomplete.
const WALK_TIMEOUT_MS = 8_000;
const MAX_ELEMENTS = 2_500;
const DESKTOP_TARGET = { kind: "desktop", display_id: "primary" } as const;

// Where to look, in order: a path named outright; the copy intentic-machine installs, the version this adapter was
// measured against; PATH; then where the driver's own installers put it (`install.sh` writes ~/.local/bin and
// /Applications/CuaDriver.app, `install.ps1` writes %LOCALAPPDATA%\Programs\Cua\cua-driver\bin).
export const cuaDriverCandidates = (env: NodeJS.ProcessEnv = environment(), home: string = homedir()): string[] => [
    ...(env["INTENTIC_CUA_DRIVER"] === undefined || env["INTENTIC_CUA_DRIVER"] === "" ? [] : [env["INTENTIC_CUA_DRIVER"]]),
    ...(process.platform === "win32" ? [] : [intenticCuaDriverPath(home)]),
    ...(env["PATH"] ?? "")
        .split(process.platform === "win32" ? ";" : ":")
        .filter((dir) => dir !== "")
        .map((dir) => join(dir, process.platform === "win32" ? "cua-driver.exe" : "cua-driver")),
    join(home, ".local", "bin", "cua-driver"),
    ...(process.platform === "darwin" ? [join(CUA_DRIVER_MAC_APP, "Contents", "MacOS", "cua-driver")] : []),
    ...(env["LOCALAPPDATA"] === undefined ? [] : [join(env["LOCALAPPDATA"], "Programs", "Cua", "cua-driver", "bin", "cua-driver.exe")]),
];

export const findCuaDriver = (env: NodeJS.ProcessEnv = environment()): string | undefined => cuaDriverCandidates(env).find((path) => existsSync(path));

// X11 keysym names, this package's vocabulary (keys.ts), as the driver spells them.
const CUA_KEYS = new Map([
    ["Return", "return"],
    ["Escape", "escape"],
    ["BackSpace", "backspace"],
    ["Delete", "delete"],
    ["Insert", "insert"],
    ["Tab", "tab"],
    ["space", "space"],
    ["Up", "up"],
    ["Down", "down"],
    ["Left", "left"],
    ["Right", "right"],
    ["Home", "home"],
    ["End", "end"],
    ["Page_Up", "pageup"],
    ["Page_Down", "pagedown"],
]);

export const cuaKey = (combo: string) => {
    const chord = parseChord(combo);
    const key = CUA_KEYS.get(chord.key) ?? (/^F\d{1,2}$/i.test(chord.key) ? chord.key.toLowerCase() : chord.key);
    return { key, modifiers: [...chord.modifiers] };
};

// A window id here is the driver's pid and window id together: every window tool asks for both.
const windowKey = (pid: number, windowId: number): string => `${pid}:${windowId}`;

// Exactly `<pid>:<window>`, digits only: a split on ":" read `1:2:anything` as window 2 of process 1.
const windowArgs = (id: string) => {
    const [, pid, windowId] = (/^(\d{1,10}):(\d{1,20})$/.exec(id) ?? []).map(Number);
    if (pid === undefined || windowId === undefined || !Number.isSafeInteger(pid) || !Number.isSafeInteger(windowId)) {
        throw new DesktopError(`"${id}" is not a window id from this device's window list.`);
    }
    return { pid, window_id: windowId };
};

const WindowRowSchema = z.object({
    pid: z.number(),
    window_id: z.number(),
    title: z.string().catch(""),
    app_name: z.string().catch("unknown"),
    is_on_screen: z.boolean().catch(true),
    // Higher is nearer the front (0.69; 0.33 counted the other way); null where the platform gives no stacking order.
    z_index: z.number().nullable().optional().catch(undefined),
    bounds: z.object({ x: length, y: length, width: length, height: length }).catch({ x: 0, y: 0, width: 0, height: 0 }),
});

const WindowsSchema = z.object({ windows: z.array(z.unknown()).catch([]) }).catch({ windows: [] });

const stackOf = (zIndex: number | null | undefined): number => zIndex ?? Number.NEGATIVE_INFINITY;

// list_windows, and get_desktop_state's own window list, frontmost first. The frontmost window is the best reading of
// focus the driver gives; with no stacking order at all, no window is said to have it.
export const parseCuaWindows = (result: ToolResult): WindowInfo[] => {
    const rows = structured(result, WindowsSchema).windows.flatMap((raw) => {
        const row = WindowRowSchema.safeParse(raw);
        return row.success && row.data.is_on_screen ? [row.data] : [];
    });
    const front = Math.max(...rows.map((row) => stackOf(row.z_index)));
    return rows
        .toSorted((left, right) => stackOf(right.z_index) - stackOf(left.z_index))
        .map(({ pid, window_id: windowId, title, app_name: app, bounds, z_index: stacking }) => ({
            id: windowKey(pid, windowId),
            title,
            app,
            bounds,
            focused: Number.isFinite(front) && stacking === front,
            pid,
        }));
};

const ScreenSizeSchema = z.object({ width: length, height: length, scale_factor: z.number().positive().catch(1) });

const ClipboardSchema = z.object({ text: z.string().catch("") }).catch({ text: "" });

const PermissionsSchema = z.object({ accessibility: z.boolean().catch(true), screen_recording: z.boolean().catch(true) }).catch({ accessibility: true, screen_recording: true });

// What to grant on a Mac, and where, in the words of System Settings. The grants belong to CuaDriver.app (bundle id
// com.trycua.driver), whose daemon does the work: not to intentic-machine, a terminal or a code editor.
export const macGrantAdvice = (missing: readonly string[]): string =>
    `On this Mac cua-driver lacks ${missing.join(" and ")}. Open System Settings › Privacy & Security, then turn on "CuaDriver" under Accessibility and under Screen Recording (named Screen & System Audio Recording on macOS 15 and later); where CuaDriver is not listed, add ${CUA_DRIVER_MAC_APP} with the + button. \`cua-driver permissions grant\`, run by the person at the Mac, walks through both. Intentic has not tested this on a Mac.`;

type Call = (name: string, args?: ToolArgs, timeoutMs?: number) => Promise<ToolResult>;

// macOS only: the two grants the driver works through, asked without raising a prompt, before anything else. Held once
// both are there; asked again while either is missing, so a grant given meanwhile is noticed on the next call.
const permittedCalls = (client: CuaClient): Call => {
    let granted = process.platform !== "darwin";
    return async (name, args = {}, timeoutMs = CALL_TIMEOUT_MS) => {
        if (!granted) {
            const status = structured(await client.call("check_permissions", { prompt: false }), PermissionsSchema);
            const missing = [...(status.accessibility ? [] : ["Accessibility"]), ...(status.screen_recording ? [] : ["Screen Recording"])];
            if (missing.length > 0) {
                throw new DesktopError(macGrantAdvice(missing));
            }
            granted = true;
        }
        return await client.call(name, args, timeoutMs);
    };
};

/* A window's controls and acting on them, by the driver's tokens, which name a row of the window's latest read and go
   stale at its next one. Kept per driver session, not per Desktop: a caller may build a new Desktop for every call (the
   sandbox's desktop tools do), and a listing made through one must be found by the next, as the driver itself finds
   it. Each window keeps the elements its last listing answered, under the ids that listing gave them, and what each of
   them is as last read. */
interface Listing {
    // A listed element's id → that element as the latest read found it, under its current token. An element the
    // latest read did not find is absent: it is gone, or changed past recognising.
    current: Map<string, UiElement>;
}

const listings = new WeakMap<CuaClient, Map<string, Listing>>();

const listingsOf = (client: CuaClient): Map<string, Listing> => {
    const known = listings.get(client);
    if (known !== undefined) {
        return known;
    }
    const fresh = new Map<string, Listing>();
    listings.set(client, fresh);
    return fresh;
};

// The row number a token or a text id ends in ("s0000000a:12" → 12, "s0000000a:text3" → 3).
const rowOf = (id: string): number => {
    const colon = id.lastIndexOf(":");
    if (colon < 0) {
        return Number.NaN;
    }
    const tail = id.startsWith("text", colon + 1) ? id.slice(colon + 5) : id.slice(colon + 1);
    return tail !== "" && /^\d+$/.test(tail) ? Number(tail) : Number.NaN;
};

interface IndexedElement {
    readonly element: UiElement;
    readonly row: number;
}

const pickNearest = (candidates: readonly IndexedElement[] | undefined, targetRow: number, taken: ReadonlySet<string>): UiElement | undefined => {
    if (candidates === undefined || candidates.length === 0) {
        return undefined;
    }
    let best: UiElement | undefined;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < candidates.length; i += 1) {
        const entry = candidates[i]!;
        if (taken.has(entry.element.id)) {
            continue;
        }
        const dist = Math.abs(entry.row - targetRow);
        if (best === undefined || dist < bestDist) {
            best = entry.element;
            bestDist = dist;
            if (dist === 0) {
                break;
            }
        }
    }
    return best;
};

/* Every listed element matched to its fresh counterpart in O(N) instead of scanning all 2,500 elements per entry.
   Same kind (control or text), role and depth, then same name (nearest row); where none has its name, the one in its
   same row (GTK 3 names a field after what was typed into it, so "Name" reads back as "Ada"). */
const rematched = (listing: Listing, fresh: readonly UiElement[]): Map<string, UiElement> => {
    const byName = new Map<string, IndexedElement[]>();
    const byRow = new Map<string, IndexedElement[]>();
    for (let i = 0; i < fresh.length; i += 1) {
        const element = fresh[i]!;
        const kind = isTextId(element.id) ? "1" : "0";
        const row = rowOf(element.id);
        const entry: IndexedElement = { element, row };
        const prefix = `${kind}\0${element.role}\0${element.depth}\0`;
        const nameKey = `${prefix}${element.name}`;
        let nameList = byName.get(nameKey);
        if (nameList === undefined) {
            nameList = [];
            byName.set(nameKey, nameList);
        }
        nameList.push(entry);
        if (!Number.isNaN(row)) {
            const rowKey = `${prefix}${row}`;
            let rowList = byRow.get(rowKey);
            if (rowList === undefined) {
                rowList = [];
                byRow.set(rowKey, rowList);
            }
            rowList.push(entry);
        }
    }
    const taken = new Set<string>();
    const current = new Map<string, UiElement>();
    for (const [listed, known] of listing.current) {
        const kind = isTextId(known.id) ? "1" : "0";
        const row = rowOf(known.id);
        const prefix = `${kind}\0${known.role}\0${known.depth}\0`;
        const now =
            pickNearest(byName.get(`${prefix}${known.name}`), row, taken) ??
            (Number.isNaN(row) ? undefined : pickNearest(byRow.get(`${prefix}${row}`), row, taken));
        if (now !== undefined) {
            taken.add(now.id);
            current.set(listed, now);
        }
    }
    return current;
};

export interface CuaElements extends Pick<Desktop, "elements" | "element" | "elementAct"> {
    // Reads elements for a WindowInfo already fetched from list_windows, avoiding a duplicate list_windows IPC call.
    readonly elementsOf: (listed: WindowInfo) => Promise<ElementTree>;
}

const elementReader = (client: CuaClient, call: Call, windows: () => Promise<WindowInfo[]>): CuaElements => {
    const store = listingsOf(client);
    // One full read of a window; undefined once the window is gone. Accepts an already-fetched WindowInfo to skip a
    // second list_windows round trip when the caller just listed windows.
    const read = async (window: string, known?: WindowInfo): Promise<{ tree: ElementTree; complete: boolean } | undefined> => {
        const listed = known ?? (await windows()).find((candidate) => candidate.id === window);
        if (listed === undefined) {
            store.delete(window);
            return undefined;
        }
        const args = { ...windowArgs(window), tree_format: "elements", include_screenshot: false, max_elements: MAX_ELEMENTS, timeout_ms: WALK_TIMEOUT_MS };
        const { elements, complete } = parseCuaElements(await call("get_window_state", args, CALL_TIMEOUT_MS + WALK_TIMEOUT_MS), listed.bounds);
        if (misattributed(elements, listed.bounds)) {
            store.delete(window);
            throw new DesktopError(
                `cua-driver answered for ${listed.app} window ${window} with controls that all lie outside it: that program never joined the accessibility bus, so its controls cannot be read (a Qt program needs DBUS_SESSION_BUS_ADDRESS when it starts). Use a screenshot and its coordinates.`,
            );
        }
        return { tree: { window: { id: window, title: listed.title, app: listed.app }, elements, truncated: !complete }, complete };
    };
    const elementsOf = async (listed: WindowInfo): Promise<ElementTree> => {
        const fresh = await read(listed.id, listed);
        if (fresh === undefined) {
            throw new DesktopError(`There is no window ${listed.id} on this device now. List the windows again.`);
        }
        store.set(listed.id, { current: new Map(fresh.tree.elements.map((element) => [element.id, element])) });
        return fresh.tree;
    };
    // A listed element as it stands now: the window read again (which replaces the driver's tokens, so every listed
    // element is found again in it), or undefined once the window or the element is gone.
    const now = async (window: string, id: string): Promise<UiElement | undefined> => {
        const listing = store.get(window);
        if (listing?.current.has(id) !== true) {
            return undefined;
        }
        const fresh = await read(window);
        if (fresh === undefined) {
            return undefined;
        }
        listing.current = rematched(listing, fresh.tree.elements);
        return listing.current.get(id);
    };
    // An action by token, in the background first, then once in the foreground where the driver says only that gets
    // through (a Chromium or Electron field, a GTK 3 tab): the window comes forward for that one action, and the driver
    // gives the focus back after.
    const byToken = async (name: string, args: ToolArgs): Promise<void> => {
        try {
            await call(name, args);
        } catch (error) {
            if (error instanceof CuaToolError && error.code === "stale_element_token") {
                throw new DesktopError("That element is from an older listing of its window. List the window's elements again.");
            }
            if (!(error instanceof CuaToolError && error.escalation === "foreground")) {
                throw error;
            }
            await call(name, { ...args, delivery_mode: "foreground" });
        }
    };
    return {
        elementsOf,
        elements: async (window) => {
            const list = await windows();
            const found = window === undefined ? list.find((candidate) => candidate.focused) : list.find((candidate) => candidate.id === window);
            if (found === undefined) {
                throw new DesktopError(
                    window === undefined
                        ? "No window has the keyboard; name one from the window list."
                        : `There is no window ${window} on this device now. List the windows again.`,
                );
            }
            return await elementsOf(found);
        },
        // Under the id the listing gave it, wherever the window has since put it.
        element: async (window, id) => {
            const found = await now(window, id);
            return found === undefined ? undefined : { ...found, id };
        },
        elementAct: async (window, id, action: ElementAction, value) => {
            const listing = store.get(window);
            const element = listing?.current.get(id);
            if (element === undefined) {
                throw new DesktopError(
                    listing === undefined
                        ? `Element ${id} is not in a listing of window ${window}. List the window's elements and use one from there.`
                        : `Element ${id} is no longer in window ${window}, or is not from its latest listing. List the window's elements again.`,
                );
            }
            if (isTextId(id)) {
                throw new DesktopError(`The ${element.role} "${element.name}" is text the window shows; there is nothing to act on.`);
            }
            if (action === "focus") {
                throw new DesktopError("cua-driver cannot give an element the keyboard on its own. Invoke it, or click it with the pointer.");
            }
            // By the token of the window's latest read, which a look since the listing may have replaced. The driver's
            // click on a token fires the element's accessibility action where it has one, which is what invoke, toggle,
            // select, expand and collapse all mean on an element that offers them.
            const token = element.id;
            await (action === "set_value" ? byToken("set_value", { element_token: token, value: value ?? "" }) : byToken("click", { element_token: token }));
        },
    };
};

// What the driver's pointer tools have no word for is refused before anything is pressed.
const assertPlain = (holding: readonly Modifier[] | undefined, holdMs: number | undefined): void => {
    if ((holding?.length ?? 0) > 0 || (holdMs ?? 0) > 0) {
        throw new DesktopError("cua-driver, which drives this desktop, holds no key and no button down while it points, so nothing was pressed.");
    }
};

const noFingers = async (): Promise<never> => {
    throw new DesktopError("cua-driver, which drives this desktop, makes no touch and no pinch. Use the mouse: left_click for a tap, scroll for a swipe.");
};

// The cua-driver half of a Desktop: everything an agent needs, through the driver alone.
export const cuaDesktop = (client: CuaClient): Desktop & { readonly elementsOf: (listed: WindowInfo) => Promise<ElementTree> } => {
    const call = permittedCalls(client);
    const screenSize = async (): Promise<ScreenFrame> => {
        const size = structured(await call("get_screen_size"), ScreenSizeSchema);
        return { width: Math.round(size.width * size.scale_factor), height: Math.round(size.height * size.scale_factor), origin: { x: 0, y: 0 } };
    };
    const windows = async (): Promise<WindowInfo[]> => parseCuaWindows(await call("list_windows", { on_screen_only: true }));
    const at = (point: Point) => ({ x: Math.round(point.x), y: Math.round(point.y) });
    const act = async (name: string, args: ToolArgs): Promise<void> => void (await call(name, { ...args, target: DESKTOP_TARGET }));
    return {
        frame: screenSize,
        // The driver captures the primary display whole; `shoot` cuts a region out of it.
        capture: async () => imageOf(await call("get_desktop_state")),
        displays: async (): Promise<DisplayInfo[]> => {
            const { width, height } = await screenSize();
            return [{ name: "primary", primary: true, bounds: { x: 0, y: 0, width, height } }];
        },
        // scope "desktop" moves the real pointer; without it 0.69 may move only the cursor it draws for the agent.
        move: async (to) => await act("move_cursor", { ...at(to), scope: "desktop" }),
        click: async (point, button: MouseButton, press) => {
            assertPlain(press?.holding, press?.holdMs);
            await act("click", { ...at(point), button, ...(press?.times === undefined || press.times === 1 ? {} : { count: press.times }) });
        },
        drag: async (path, press) => {
            assertPlain(press?.holding, press?.holdMs);
            const [from, to, ...more] = path;
            if (from === undefined || to === undefined || more.length > 0) {
                throw new DesktopError("cua-driver, which drives this desktop, drags from one place straight to another. Leave `via` out.");
            }
            await act("drag", { from_x: Math.round(from.x), from_y: Math.round(from.y), to_x: Math.round(to.x), to_y: Math.round(to.y) });
            return undefined;
        },
        touch: noFingers,
        pinch: noFingers,
        type: async (text) => void (await act("type_text", { text })),
        key: async (combo) => await act("press_key", cuaKey(combo)),
        scroll: async (point, direction: ScrollDirection, amount, holding) => {
            assertPlain(holding, undefined);
            await act("scroll", { ...at(point), direction, by: "line", amount: Math.min(50, notchesOf(amount)) });
        },
        windows,
        focusWindow: async (id) => void (await call("bring_to_front", windowArgs(id))),
        launch: async (target) =>
            void (await call("launch_app", looksLikeUrl(target) ? { urls: [target] } : existsSync(target) ? { launch_path: target } : { name: target })),
        readClipboard: async () => structured(await call("clipboard_read", { include_text: true }), ClipboardSchema).text,
        writeClipboard: async (text) => void (await call("clipboard_write", { text })),
        ...elementReader(client, call, windows),
    };
};

