import { type Desktop, DesktopError, type ElementAction, type ElementTree, type Rect, type UiElement, type WindowInfo } from "../types.js";

/* THE CONTROLS OF A SCREEN ONE APP DRAWS (2026-12-31). Intentic OS has no accessibility bus: its tabs, its launcher and its
   settings are pages of Intentic Browser's, which says itself what can be pressed in each of its windows and where. Read
   from there, in the pixels of the window's own page, and pressed on the screen, as a person would: there is no other way
   in. A web page is one element here, read and worked in through the browser. */

export interface DrawnShell {
    // The window's own page, in its CSS pixels.
    readonly width: number;
    readonly height: number;
    readonly elements: readonly (Rect & Omit<UiElement, "bounds" | "depth" | "value"> & { readonly value?: string })[];
    // The web pages that stand in the window.
    readonly pages: readonly (Rect & { readonly tab: number; readonly title?: string | null })[];
}

export interface ShellSource {
    // What its windows' programs are called in the window list.
    readonly apps: readonly string[];
    // What the window with this title says of itself.
    readonly read: (title: string) => Promise<DrawnShell>;
}

type Elements = Pick<Desktop, "elements" | "element" | "elementAct">;
type Hands = Pick<Desktop, "windows" | "focusWindow" | "click" | "key" | "type">;

const placedIn =
    (window: WindowInfo, shell: DrawnShell) =>
    ({ x, y, width, height }: Rect): Rect => {
        const [across, down] = [window.bounds.width / shell.width, window.bounds.height / shell.height];
        const [left, top] = [Math.round(x * across), Math.round(y * down)];
        return {
            x: window.bounds.x + left,
            y: window.bounds.y + top,
            width: Math.round((x + width) * across) - left,
            height: Math.round((y + height) * down) - top,
        };
    };

const treeOf = (window: WindowInfo, shell: DrawnShell): ElementTree => {
    const placed = placedIn(window, shell);
    return {
        window: { id: window.id, title: window.title, app: window.app },
        elements: [
            ...shell.elements.map(({ id, role, name, value, enabled, focused, actions, ...at }): UiElement => ({ id, role, name, value, enabled, focused, actions, bounds: placed(at), depth: 0 })),
            ...shell.pages.map(
                ({ tab, title, ...at }): UiElement => ({ id: `page-${tab}`, role: "document", name: title ?? "", value: undefined, enabled: true, focused: false, actions: [], bounds: placed(at), depth: 0 }),
            ),
        ],
        truncated: false,
    };
};

/** What a window's controls are read with: `source` for its own windows, and `others` for every other. */
export const shellElements = (source: ShellSource, screen: Hands, others: Elements): Elements => {
    const find = async (window: string | undefined): Promise<WindowInfo> => {
        const windows = await screen.windows();
        const found = windows.find((candidate) => (window === undefined ? candidate.focused : candidate.id === window));
        if (found === undefined) {
            throw new DesktopError(window === undefined ? "No window has the keyboard; name one from the window list." : `Window ${window} is no longer open. List the windows again.`);
        }
        return found;
    };
    const read = async (window: string | undefined): Promise<ElementTree> => {
        const found = await find(window);
        return source.apps.includes(found.app) ? treeOf(found, await source.read(found.title)) : await others.elements(found.id);
    };
    const element = async (window: string, id: string): Promise<UiElement | undefined> => (await read(window)).elements.find((candidate) => candidate.id === id);
    return {
        elements: read,
        element,
        elementAct: async (window, id, action: ElementAction, value) => {
            if (!source.apps.includes((await find(window)).app)) {
                await others.elementAct(window, id, action, value);
                return;
            }
            // Under another window's, a press would be that one's.
            await screen.focusWindow(window);
            const at = (await element(window, id))?.bounds;
            if (at === undefined) {
                throw new DesktopError("That control is no longer in that window. List its elements again.");
            }
            await screen.click({ x: Math.floor(at.x + at.width / 2), y: Math.floor(at.y + at.height / 2) }, "left");
            if (action === "set_value") {
                await screen.key("ctrl+a");
                await (value === undefined || value === "" ? screen.key("Delete") : screen.type(value));
            }
        },
    };
};
