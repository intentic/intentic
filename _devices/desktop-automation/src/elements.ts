import { isWindowId } from "./parse.js";
import { type Desktop, DesktopError, type ElementAction, type UiElement } from "./types.js";
import { elementNow, type ElementRefs, frameName, viewFrame } from "./view.js";
import { type FrameLog, toImage } from "./frames.js";

/* A window's controls, read from the platform's accessibility tree rather than off its pixels: each has a role, a
   name and a ref, and can be clicked through the pointer or acted on without it (invoke a button, set a field,
   toggle a box). The second works on a window in the background, takes nobody's mouse, and does not depend on a
   coordinate being read right off a shrunk screenshot. Shared by every place an agent drives a desktop; what an agent
   is allowed to read or act on is the calling tool's to decide before it gets here. */

// Roles a person operates, as roleOf spells UI Automation's and AT-SPI spells its own; the rest of a tree is layout.
// "text" is left out: UI Automation's is a label, and an AT-SPI entry that offers set_value earns its line anyway.
const OPERABLE = new Set([
    "button",
    "split button",
    "push button",
    "toggle button",
    "edit",
    "entry",
    "password text",
    "document",
    "check box",
    "radio button",
    "combo box",
    "list item",
    "menu item",
    "check menu item",
    "radio menu item",
    "tab item",
    "page tab",
    "hyperlink",
    "link",
    "tree item",
    "slider",
    "spinner",
    "spin button",
    "data item",
    "header item",
]);

// Past this a listing stops being a list anybody reads; `query` narrows it instead.
const MAX_SHOWN = 150;

// Whether an element earns a line: something a person could operate, with something to call it by.
export const operable = (element: UiElement): boolean => {
    const acts = element.actions.some((action) => action !== "focus");
    const named = element.name.trim() !== "" || element.value !== undefined || element.role === "edit" || element.role === "entry";
    return (OPERABLE.has(element.role) || acts) && named;
};

// With a query, every element whose role, name or value contains it, operable or not: asking for "Total" should find
// the label that says it.
const matches = (element: UiElement, query: string): boolean =>
    [element.role, element.name, element.value ?? ""].some((field) => field.toLowerCase().includes(query.toLowerCase()));

export const quoted = (text: string): string => JSON.stringify(text.length > 80 ? `${text.slice(0, 80)}…` : text);

// Held to the window lists' own spellings before a backend puts it into a command, as focus_window's is.
export const assertWindowId = (window: string | undefined): void => {
    if (window !== undefined && !isWindowId(window)) {
        throw new DesktopError(`"${window}" is not a window id: take a window list first and pass the id in brackets.`);
    }
};

// The words a listing uses for the tools around it, which differ between a person's machine and the sandbox.
export interface ElementWords {
    // The tool that points and clicks: "device" on a person's machine, "input" on the sandbox's desktop.
    readonly pointerTool: string;
}

export interface ElementQuery {
    readonly window?: string | undefined;
    readonly query?: string | undefined;
}

// A window's controls as the lines an agent reads, each with a ref minted into `refs` (replacing every earlier one)
// and its place in the pixels of the newest screenshot in `log`.
export const listElements = async (screen: Desktop, input: ElementQuery, refs: ElementRefs, log: FrameLog, words: ElementWords): Promise<string> => {
    assertWindowId(input.window);
    const tree = await screen.elements(input.window);
    const query = input.query?.trim() ?? "";
    const chosen = tree.elements.filter((element) => (query === "" ? operable(element) : matches(element, query)));
    const shown = chosen.slice(0, MAX_SHOWN);
    const minted = refs.mint(tree.window.id, shown);
    const header =
        `Window [${tree.window.id}] ${quoted(tree.window.title)} (${tree.window.app}): ${
            query === "" ? `${chosen.length} controls` : `${chosen.length} elements matching ${quoted(query)}`
        }${shown.length < chosen.length ? `, the first ${shown.length} shown (pass query to narrow)` : ""
        }${tree.truncated ? `; the window has more than could be read, so some are missing` : ""
        }.`;
    if (shown.length === 0) {
        return `${header} ${query === "" ? "This window offers no controls to its accessibility tree; use a screenshot and coordinates instead." : "Try a shorter query, or none."}`;
    }
    const frame = await viewFrame(screen, log);
    const rows = shown.map((element, index) => {
        const placed = element.bounds.width > 0 && element.bounds.height > 0 ? toImage(frame, element.bounds) : undefined;
        const at = placed === undefined ? "position unknown" : `at ${placed.x},${placed.y} ${placed.width}×${placed.height}`;
        const value = element.value === undefined ? "" : ` = ${quoted(element.value)}`;
        const state = [element.focused ? "focused" : "", element.enabled ? "" : "disabled"].filter((word) => word !== "").join(", ");
        const actions = element.actions.join(" ");
        return `${minted[index]} ${element.role} ${quoted(element.name)}${value} ${at}${state === "" ? "" : ` (${state})`}${actions === "" ? "" : ` [${actions}]`}`;
    });
    return [
        header,
        `Positions are pixels in ${frameName(frame)}. Pass a ref as \`element\` to the ${words.pointerTool} tool to click it, or to ui_act to act on it without the pointer. Refs hold until the next listing.`,
        ...rows,
    ].join("\n");
};

const ACTION_WORDS = {
    invoke: "Pressed",
    set_value: "Set",
    toggle: "Toggled",
    expand: "Expanded",
    collapse: "Collapsed",
    select: "Selected",
    focus: "Focused",
} satisfies Record<ElementAction, string>;

export interface ElementActCall {
    readonly element: string;
    readonly action: ElementAction;
    readonly value?: string | undefined;
}

// What set_value needs before anything is looked up: a call without a value is refused in words, not sent as "".
export const assertActValue = (input: ElementActCall): void => {
    if (input.action === "set_value" && input.value === undefined) {
        throw new DesktopError(`"value" is what set_value writes into the element; pass it, even as "" to clear the field.`);
    }
};

/* One accessibility action on one element, found again by its ref, and the sentence that says what was done. Only an
   action the element offers now is sent. `beforeAct` runs once everything is checked and nothing has moved yet: where
   a caller says on screen that it is acting. Set text is described by its length, never echoed. */
export const actOnElement = async (
    screen: Desktop,
    input: ElementActCall,
    refs: ElementRefs,
    beforeAct: () => Promise<void> = async () => {},
): Promise<string> => {
    assertActValue(input);
    const known = refs.resolve(input.element);
    const { element, described } = await elementNow(screen, refs, input.element);
    if (!element.actions.includes(input.action)) {
        throw new DesktopError(
            `The ${described} (${input.element}) does not offer ${input.action}; it offers ${element.actions.length === 0 ? "nothing but the pointer" : element.actions.join(", ")}.`,
        );
    }
    await beforeAct();
    await screen.elementAct(known.window, known.id, input.action, input.value);
    const what = input.action === "set_value" ? `${described} to ${input.value?.length ?? 0} characters` : described;
    return `${ACTION_WORDS[input.action]} the ${what} (${input.element}).`;
};
