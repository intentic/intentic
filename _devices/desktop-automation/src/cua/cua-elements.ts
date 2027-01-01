import type { ToolResult } from "./cua-client.js";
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

interface Frame {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

interface ElementRow {
    readonly element_token: string;
    readonly element_index: number | undefined;
    readonly role: string;
    readonly label: string | undefined;
    readonly value: string | undefined;
    readonly actions: readonly string[];
    readonly enabled: boolean;
    readonly selected: boolean | undefined;
    readonly depth: number;
    readonly frame: Frame | undefined;
}

type RawJson = string | number | boolean | null | readonly RawJson[] | RawJsonObject;
interface RawJsonObject {
    readonly [key: string]: RawJson | undefined;
}

const isJsonString = (value: RawJson | undefined): value is string => typeof value === "string";
const isJsonNumber = (value: RawJson | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const isJsonBoolean = (value: RawJson | undefined): value is boolean => typeof value === "boolean";
const isJsonObject = (value: RawJson | undefined): value is RawJsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isJsonArray = (value: RawJson | undefined): value is readonly RawJson[] => Array.isArray(value);

const finiteOrZero = (value: RawJson | undefined): number => (isJsonNumber(value) ? value : 0);

const parseFrame = (raw: RawJson | undefined): Frame | undefined =>
    isJsonObject(raw) ? { x: finiteOrZero(raw["x"]), y: finiteOrZero(raw["y"]), w: finiteOrZero(raw["w"]), h: finiteOrZero(raw["h"]) } : undefined;

const parseActions = (raw: RawJson | undefined): string[] => {
    if (!isJsonArray(raw)) {
        return [];
    }
    const out: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
        const item = raw[i];
        if (!isJsonString(item)) {
            return [];
        }
        out.push(item);
    }
    return out;
};

// Direct row readers matching the previous Zod schemas with zero per-row schema dispatch across 2,500+ controls.
const parseElementRow = (raw: RawJson | undefined): ElementRow | undefined => {
    if (!isJsonObject(raw)) {
        return undefined;
    }
    const token = raw["element_token"];
    if (!isJsonString(token) || token.length === 0) {
        return undefined;
    }
    const idx = raw["element_index"];
    const role = raw["role"];
    const label = raw["label"];
    const value = raw["value"];
    const enabled = raw["enabled"];
    const selected = raw["selected"];
    return {
        element_token: token,
        element_index: isJsonNumber(idx) ? idx : undefined,
        role: isJsonString(role) ? role : "",
        label: isJsonString(label) ? label : undefined,
        value: isJsonString(value) ? value : undefined,
        actions: parseActions(raw["actions"]),
        enabled: isJsonBoolean(enabled) ? enabled : true,
        selected: isJsonBoolean(selected) ? selected : undefined,
        depth: finiteOrZero(raw["depth"]),
        frame: parseFrame(raw["frame"]),
    };
};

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
const textsOf = (observations: readonly RawJson[], snapshot: string, controls: readonly Control[], window: Rect): Map<number | undefined, UiElement[]> => {
    const named = new Map<number | undefined, string>();
    for (let i = 0; i < controls.length; i += 1) {
        const control = controls[i]!;
        named.set(control.index, control.element.name);
    }
    const texts = new Map<number | undefined, UiElement[]>();
    const seenNames = new Map<number | undefined, Set<string>>();
    for (let index = 0; index < observations.length; index += 1) {
        const raw = observations[index];
        if (!isJsonObject(raw)) {
            continue;
        }
        const rawLabel = raw["label"];
        const rawValue = raw["value"];
        const label = isJsonString(rawLabel) ? rawLabel : undefined;
        const value = isJsonString(rawValue) ? rawValue : undefined;
        const name = readable(label);
        if (name === "" && (value ?? "") === "") {
            continue;
        }
        const rawParent = raw["parent_index"];
        const parentIdx = isJsonNumber(rawParent) ? rawParent : undefined;
        const under = named.has(parentIdx) ? parentIdx : undefined;
        if (name !== "") {
            if (named.get(under) === name) {
                continue;
            }
            let seen = seenNames.get(under);
            if (seen === undefined) {
                seen = new Set<string>();
                seenNames.set(under, seen);
            } else if (seen.has(name)) {
                continue;
            }
            seen.add(name);
        }
        const depth = finiteOrZero(raw["depth"]);
        const rawRole = raw["role"];
        const text: UiElement = {
            id: textId(snapshot, index),
            role: cuaRole(isJsonString(rawRole) ? rawRole : ""),
            name,
            value,
            bounds: placeOf(parseFrame(raw["frame"]), depth, window),
            enabled: true,
            focused: false,
            actions: [],
            depth,
        };
        let bucket = texts.get(under);
        if (bucket === undefined) {
            bucket = [];
            texts.set(under, bucket);
        }
        bucket.push(text);
    }
    return texts;
};

export interface ParsedCuaElements {
    readonly elements: UiElement[];
    readonly complete: boolean;
}

// One snapshot in reading order: each control, then the text rows read under it, and text with no control last.
export const parseCuaElements = (result: ToolResult, window: Rect): ParsedCuaElements => {
    // SAFETY: `structuredContent` was decoded from JSON in cua-client.ts, so every nested value is a JSON value.
    const rawStructured = result.structuredContent as RawJson | undefined;
    const content: RawJsonObject = isJsonObject(rawStructured) ? rawStructured : {};
    const rawSnapshot = content["snapshot_id"];
    const rawEls = content["elements"];
    const rawObs = content["observations"];
    const rawComplete = content["elements_complete"];
    const rawTruncated = content["truncated"];
    const snapshotId = isJsonString(rawSnapshot) ? rawSnapshot : "";
    const rawElements = isJsonArray(rawEls) ? rawEls : [];
    const rawObservations = isJsonArray(rawObs) ? rawObs : [];
    const elementsComplete = isJsonBoolean(rawComplete) ? rawComplete : true;
    const truncated = isJsonBoolean(rawTruncated) ? rawTruncated : false;

    const controls: Control[] = [];
    for (let i = 0; i < rawElements.length; i += 1) {
        const row = parseElementRow(rawElements[i]);
        if (row === undefined) {
            continue;
        }
        const added = controlOf(row, window);
        for (let j = 0; j < added.length; j += 1) {
            controls.push(added[j]!);
        }
    }
    const texts = textsOf(rawObservations, snapshotId, controls, window);
    const elements: UiElement[] = [];
    for (let i = 0; i < controls.length; i += 1) {
        const control = controls[i]!;
        elements.push(control.element);
        if (control.index !== undefined) {
            const under = texts.get(control.index);
            if (under !== undefined) {
                for (let j = 0; j < under.length; j += 1) {
                    elements.push(under[j]!);
                }
            }
        }
    }
    const orphan = texts.get(undefined);
    if (orphan !== undefined) {
        for (let j = 0; j < orphan.length; j += 1) {
            elements.push(orphan[j]!);
        }
    }
    return { elements, complete: elementsComplete && !truncated };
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
