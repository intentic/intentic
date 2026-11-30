import { drawMarks } from "./draw.js";
import { assertWindowId, type ElementWords, operable, quoted } from "./elements.js";
import { type Frame, type FrameLog, type Shot, shootPixels, toImage } from "./frames.js";
import { encodePng } from "./png.js";
import { type Desktop, DesktopError, type ElementTree, type Rect, type UiElement } from "./types.js";
import type { ElementRefs, ScreenshotTarget } from "./view.js";

export { drawMarks, labelSize, MARK_COLOURS, type MarkBox, markColour, placeLabels } from "./draw.js";

/* A set-of-marks screenshot: the frame an agent asked for, with a numbered box on each control of one window it can
   see, and a legend tying each number to an element ref. The agent reads "the Save button is 4" off the picture and
   clicks ref …4, rather than estimating where the button's pixels are. Refs are minted into the same ElementRefs as a
   listing's, so the next pointer or ui_act call takes them, and the listing after replaces them. */

// Past this the boxes bury the screen they mark; ui_elements with a query reaches the rest.
export const MAX_MARKS = 100;

// A box narrower or shorter than this, once shrunk into the image, is too small to see or to number.
const MIN_SIDE = 3;

export interface Mark {
    readonly element: UiElement;
    // Where the element falls in the frame's image, clipped to it.
    readonly box: Rect;
}

const clipToImage = (rect: Rect, frame: Frame): Rect | undefined => {
    const x = Math.max(0, rect.x);
    const y = Math.max(0, rect.y);
    const width = Math.min(frame.width, rect.x + rect.width) - x;
    const height = Math.min(frame.height, rect.y + rect.height) - y;
    return width >= MIN_SIDE && height >= MIN_SIDE ? { x, y, width, height } : undefined;
};

// Which elements get a mark on a frame: each a person could operate now (enabled, with a name, as a listing would show
// it) whose place falls inside the image, one per place, in the tree's reading order.
export const marksFor = (elements: readonly UiElement[], frame: Frame): Mark[] => {
    const taken = new Set<string>();
    return elements.flatMap((element) => {
        if (!element.enabled || element.bounds.width <= 0 || element.bounds.height <= 0 || !operable(element)) {
            return [];
        }
        const box = clipToImage(toImage(frame, element.bounds), frame);
        const place = box === undefined ? "" : `${box.x},${box.y},${box.width},${box.height}`;
        if (box === undefined || taken.has(place)) {
            return [];
        }
        taken.add(place);
        return [{ element, box }];
    });
};

export interface MarkedShot {
    readonly shot: Shot;
    // What the numbers mean, or why there are none: said after the shot's own description.
    readonly legend: string;
}

const windowName = (tree: ElementTree): string => `window [${tree.window.id}] ${quoted(tree.window.title)} (${tree.window.app})`;

const legendLine = (index: number, mark: Mark, ref: string | undefined): string => {
    const value = mark.element.value === undefined ? "" : ` = ${quoted(mark.element.value)}`;
    return `[${index + 1}] ${mark.element.role} ${quoted(mark.element.name)}${value} ref=${ref ?? "?"}`;
};

/* A screenshot of `region` (the whole desktop when undefined) marked with the controls of the window `target` names,
   or of the focused window when it names none. Where the controls cannot be read (no accessibility reader here), the
   screenshot is still taken and the legend says why it carries no marks, so the agent goes on by coordinates. */
export const markedShot = async (
    screen: Desktop,
    log: FrameLog,
    refs: ElementRefs,
    target: ScreenshotTarget,
    region: Rect | undefined,
    words: ElementWords,
): Promise<MarkedShot> => {
    const window = target.kind === "window" ? target.id : undefined;
    assertWindowId(window);
    let tree: ElementTree | undefined;
    let unread = "";
    try {
        tree = await screen.elements(window);
    } catch (error) {
        if (!(error instanceof DesktopError)) {
            throw error;
        }
        unread = error.message;
    }
    // After the tree, so the picture is at least as new as the places drawn on it.
    const { frame, pixels, unchanged } = await shootPixels(screen, log, region);
    if (tree === undefined) {
        return { shot: { frame, png: encodePng(pixels), unchanged }, legend: `No marks on it: ${unread}` };
    }
    const found = marksFor(tree.elements, frame);
    if (found.length === 0) {
        return {
            shot: { frame, png: encodePng(pixels), unchanged },
            legend: `No marks on it: the ${windowName(tree)} shows no control this screenshot can see${tree.elements.length === 0 ? " (its accessibility tree is empty)" : ""}. Use coordinates read off it, or mark another window.`,
        };
    }
    const marks = found.slice(0, MAX_MARKS);
    const minted = refs.mint(tree.window.id, marks.map((mark) => mark.element));
    const drawn = drawMarks(pixels, marks.map((mark, index) => ({ label: String(index + 1), box: mark.box })));
    const more = marks.length < found.length ? `, the first ${marks.length} of ${found.length} (ui_elements with a query finds the rest)` : "";
    return {
        shot: { frame, png: encodePng(drawn), unchanged },
        legend: [
            `Marked ${marks.length} controls of the ${windowName(tree)}${more}. Each number on the image is one line below; pass its ref as \`element\` to the ${words.pointerTool} tool to click it, or to ui_act to act on it without the pointer. Refs hold until the next listing or marked screenshot.`,
            ...marks.map((mark, index) => legendLine(index, mark, minted[index])),
        ].join("\n"),
    };
};
