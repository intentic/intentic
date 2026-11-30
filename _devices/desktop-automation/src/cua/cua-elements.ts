import { z } from "zod";
import { length, structured, type ToolResult } from "./cua-client.js";
import type { ElementAction, Rect, UiElement } from "../types.js";

/* A get_window_state snapshot (cua-driver-rs 0.69, `tree_format: "elements"`) as this package's UiElements. */

/* Roles in the vocabulary every backend here answers in, UI Automation's (parse.ts `roleOf`): "button", "edit",
   "hyperlink", "tab item"… AT-SPI and AX name the same controls their own way ("push button", "entry", "link",
   "AXTextField"), and a reader that filters by role should not need to know which platform it is on. A role with no
   counterpart passes through in lower case. */
const ROLES = new Map([
    ["push button", "button"],
    ["toggle button", "button"],
    ["disclosure triangle", "button"],
    ["entry", "edit"],
    ["text box", "edit"],
    ["password text", "edit"],
    ["text", "edit"],
    ["text field", "edit"],
    ["text area", "edit"],
    ["secure text field", "edit"],
    ["search field", "edit"],
    ["terminal", "edit"],
    ["spin button", "spinner"],
    ["incrementor", "spinner"],
    ["link", "hyperlink"],
    ["page tab", "tab item"],
    ["page tab list", "tab"],
    ["tab group", "tab"],
    ["check menu item", "menu item"],
    ["radio menu item", "menu item"],
    ["menu bar item", "menu item"],
    ["pop up button", "combo box"],
    ["table cell", "data item"],
    ["table row", "data item"],
    ["cell", "data item"],
    ["row", "data item"],
    ["column header", "header item"],
    ["row header", "header item"],
    ["table column header", "header item"],
    ["table row header", "header item"],
    ["document web", "document"],
    ["document frame", "document"],
    ["document text", "document"],
    ["web area", "document"],
    ["heading", "text"],
    ["paragraph", "text"],
    ["static", "text"],
    ["static text", "text"],
    ["label", "text"],
    ["caption", "text"],
    ["frame", "window"],
    ["dialog", "window"],
    ["file chooser", "window"],
    ["list box", "list"],
    ["outline", "tree"],
    ["toolbar", "tool bar"],
    ["icon", "image"],
    ["panel", "pane"],
    ["filler", "pane"],
    ["scroll pane", "pane"],
    ["viewport", "pane"],
    ["split pane", "pane"],
    ["layered pane", "pane"],
    ["root pane", "pane"],
    ["internal frame", "pane"],
    ["generic", "pane"],
    ["section", "group"],
    ["grouping", "group"],
    ["form", "group"],
    ["article", "group"],
    ["landmark", "group"],
    ["alert", "group"],
    ["block quote", "group"],
]);

// "AXTextField" → "edit", "push button" → "button", "slider" as it is.
export const cuaRole = (raw: string): string => {
    const spelled = raw.startsWith("AX") ? raw.slice(2).replace(/([a-z])([A-Z])/g, "$1 $2") : raw;
    const lower = spelled.trim().toLowerCase();
    return ROLES.get(lower) ?? lower;
};

// Chromium names a container after its children with one U+FFFC per embedded object ("￼￼￼"): text nobody can read.
const readable = (text: string | undefined): string => (text ?? "").replaceAll("￼", "").trim();

const FrameSchema = z.object({ x: length, y: length, w: length, h: length });

type Frame = z.infer<typeof FrameSchema>;

const ElementRowSchema = z.object({
    element_token: z.string().min(1),
    element_index: z.number().optional().catch(undefined),
    role: z.string().catch(""),
    label: z.string().optional().catch(undefined),
    value: z.string().optional().catch(undefined),
    actions: z.array(z.string()).catch([]),
    enabled: z.boolean().catch(true),
    selected: z.boolean().optional().catch(undefined),
    depth: length,
    // In screen pixels on every platform; absent where the toolkit reports no usable bounds.
    frame: FrameSchema.optional().catch(undefined),
});

type ElementRow = z.infer<typeof ElementRowSchema>;

// A row the driver reads but offers no token for (0.69 lists static text apart from controls): read, never acted on.
const ObservationSchema = z.object({
    role: z.string().catch(""),
    label: z.string().optional().catch(undefined),
    value: z.string().optional().catch(undefined),
    parent_index: z.number().optional().catch(undefined),
    depth: length,
    frame: FrameSchema.optional().catch(undefined),
});

const ElementsSchema = z
    .object({
        snapshot_id: z.string().catch(""),
        elements: z.array(z.unknown()).catch([]),
        observations: z.array(z.unknown()).catch([]),
        elements_complete: z.boolean().catch(true),
        truncated: z.boolean().catch(false),
    })
    .catch({ snapshot_id: "", elements: [], observations: [], elements_complete: true, truncated: false });

const UNKNOWN_PLACE: Rect = { x: 0, y: 0, width: 0, height: 0 };

// Where an element is on the desktop, or nowhere known. The driver's `frame` is already in desktop pixels, so it is
// taken as it is, with one exception: GTK 4 reports every child at its toplevel's own origin, so a child there is a
// position nobody knows rather than a corner to click. Measured on zenity 4.1 under cua-driver 0.33.4 (2026-10-05) and
// again under 0.69.0 (2026-11-30): every control of a dialog at the dialog's own top-left.
const placeOf = (frame: Frame | undefined, depth: number, window: Rect): Rect => {
    if (frame === undefined) {
        return UNKNOWN_PLACE;
    }
    const placed = { x: frame.x, y: frame.y, width: frame.w, height: frame.h };
    const atWindowOrigin = placed.x === window.x && placed.y === window.y && (placed.width !== window.width || placed.height !== window.height);
    return depth > 0 && atWindowOrigin ? UNKNOWN_PLACE : placed;
};

const INVOKES = /^(click|press|activate|jump|invoke|open|default\.activate)$/;
// Chromium offers doDefault on every container; it means "press" only on these.
const DEFAULT_PRESSES = /^(hyperlink|menu item|tab item|list item|tree item|radio button)$/;
const TOGGLES = /^(check box|radio button)$/;
const RAW_TOGGLES = /^(toggle button|check menu item|radio menu item|switch|AXCheckBox|AXRadioButton)$/;
const SELECTS = /^(tab item|list item|tree item|data item|radio button)$/;
const SETTABLE = /^(edit|spinner|slider)$/;

// What an element offers, read off the accessibility actions the driver names and its role. No "focus": the driver
// has no way to give an element the keyboard without acting on it.
const actionsOf = (row: ElementRow, role: string): ElementAction[] => {
    const names = row.actions.map((name) => name.toLowerCase());
    const presses = names.some((name) => INVOKES.test(name)) || (names.includes("dodefault") && DEFAULT_PRESSES.test(role));
    const toggles = TOGGLES.test(role) || RAW_TOGGLES.test(row.role) || names.some((name) => /^(check|uncheck|toggle)$/.test(name));
    return [
        ...(presses && !toggles ? (["invoke"] as const) : []),
        ...(SETTABLE.test(role) || row.role === "AXComboBox" ? (["set_value"] as const) : []),
        ...(toggles ? (["toggle"] as const) : []),
        ...(names.some((name) => /expand|collapse|contract/.test(name)) ? (["expand", "collapse"] as const) : []),
        ...(SELECTS.test(role) ? (["select"] as const) : []),
    ];
};

// A toggle's or a selectable's state, where the toolkit gives no value of its own: "on"/"off" for a check box, as the
// Windows backend says it, and "selected" for a tab or a row that is.
const stateValue = (row: ElementRow, actions: readonly ElementAction[]): string | undefined => {
    if (row.selected === undefined) {
        return undefined;
    }
    if (actions.includes("toggle")) {
        return row.selected ? "on" : "off";
    }
    return row.selected ? "selected" : undefined;
};

// An observation's id: the snapshot's, so it goes stale with its tokens, and spelled so the driver would never take it
// for one of its own (`s<8 hex>:<n>`).
const textId = (snapshot: string, index: number): string => `${snapshot}:text${index}`;
export const isTextId = (id: string): boolean => /:text\d+$/.test(id);

interface Control {
    readonly index: number | undefined;
    readonly element: UiElement;
}

const controlOf = (row: ElementRow, window: Rect): Control[] => {
    const role = cuaRole(row.role);
    const actions = actionsOf(row, role);
    const name = readable(row.label);
    const value = row.value ?? stateValue(row, actions);
    // A container with no name, no value and nothing to do is layout.
    if (name === "" && (value ?? "") === "" && actions.length === 0 && /^(pane|group)$/.test(role)) {
        return [];
    }
    const { element_token: id, enabled, depth } = row;
    return [{ index: row.element_index, element: { id, role, name, value, bounds: placeOf(row.frame, depth, window), enabled, focused: false, actions, depth } }];
};

// The text rows of a snapshot, grouped under the control they were read in (undefined: none in the listing). A row
// that only repeats its control's name (a button's own label, a heading's text) or a row beside it says nothing new.
const textsOf = (observations: readonly unknown[], snapshot: string, controls: readonly Control[], window: Rect): Map<number | undefined, UiElement[]> => {
    const named = new Map(controls.map((control) => [control.index, control.element.name]));
    const texts = new Map<number | undefined, UiElement[]>();
    observations.forEach((raw, index) => {
        const row = ObservationSchema.safeParse(raw);
        const name = row.success ? readable(row.data.label) : "";
        if (!row.success || (name === "" && (row.data.value ?? "") === "")) {
            return;
        }
        const under = named.has(row.data.parent_index) ? row.data.parent_index : undefined;
        if (name !== "" && (named.get(under) === name || (texts.get(under) ?? []).some((text) => text.name === name))) {
            return;
        }
        const text: UiElement = {
            id: textId(snapshot, index),
            role: cuaRole(row.data.role),
            name,
            value: row.data.value,
            bounds: placeOf(row.data.frame, row.data.depth, window),
            enabled: true,
            focused: false,
            actions: [],
            depth: row.data.depth,
        };
        texts.set(under, [...(texts.get(under) ?? []), text]);
    });
    return texts;
};

// One snapshot in reading order: each control, then the text rows read under it, and text with no control last.
export const parseCuaElements = (result: ToolResult, window: Rect) => {
    const snapshot = structured(result, ElementsSchema);
    const controls = snapshot.elements.flatMap((raw) => {
        const row = ElementRowSchema.safeParse(raw);
        return row.success ? controlOf(row.data, window) : [];
    });
    const texts = textsOf(snapshot.observations, snapshot.snapshot_id, controls, window);
    const elements = [
        ...controls.flatMap((control) => [control.element, ...(control.index === undefined ? [] : (texts.get(control.index) ?? []))]),
        ...(texts.get(undefined) ?? []),
    ];
    return { elements, complete: snapshot.elements_complete && !snapshot.truncated };
};

/* A snapshot that is not the window's (cua-driver-rs 0.69.0, 2026-11-30): asked for a process that never joined the
   accessibility bus (a Qt program started without a session bus), the driver answered with the tree of another
   process of the same program, under the pid and window it was asked for. Acting on it would act on that other window.
   Told apart by place: none of the controls it placed falls inside the window asked about. */
export const misattributed = (elements: readonly UiElement[], window: Rect): boolean => {
    const placed = elements.filter((element) => element.bounds.width > 0 && element.bounds.height > 0);
    if (placed.length === 0 || window.width <= 0 || window.height <= 0) {
        return false;
    }
    return placed.every(
        (element) =>
            element.bounds.x >= window.x + window.width ||
            element.bounds.x + element.bounds.width <= window.x ||
            element.bounds.y >= window.y + window.height ||
            element.bounds.y + element.bounds.height <= window.y,
    );
};
