import type { BrowserViewServerMessage, InspectedElement, PictureRect, PictureSize } from "@intentic/sandbox-contract/browser-wire";
import type { BrowserContext, CDPSession, Page } from "playwright";
import { z } from "zod";
import { foldText, locatorFor, selectorFor, type PathStep } from "./element-locator.js";

// WHAT THE PERSON POINTS AT ON THE LIVE PICTURE (the editor's Point mode): the element under a point of the picture,
// read off the page the view shows over a CDP session of the view's own. Nothing here changes the page: no focus, no
// scroll, no highlight drawn into it (the editor draws the box over its picture), no DOM agent left enabled, so the
// agent driving the same tab sees nothing of it and its own screenshots carry no trace.
//
// A point arrives in the picture's own pixels with the size of the picture they were measured on, so it lands on the
// page in proportion to the page's viewport whichever way the picture travels (video, frames, castd) and whatever phone
// it wears: each path's picture is the viewport alone.

// The message an inspection answers with, less the id the socket stamps on it.
export type Inspection = Omit<Extract<BrowserViewServerMessage, { type: "inspected" }>, "type" | "id">;

// The longest text said for an element; a container's text is a page, and the agent has the page.
const TEXT_MAX = 200;

// IN THE PAGE, `this` the element the hit landed on: the control it is part of, if one holds it within a few levels (the
// label inside a button, the icon inside a link), since "this button" is what a person pointing at the word means.
// Self-contained: it is sent to the page as source.
function controlOf(this: Element): Element {
    const CONTROLS = `a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option]`;
    const control = this.closest(CONTROLS);
    if (control === null || control === this) {
        return control ?? this;
    }
    let depth = 1;
    for (let at = this.parentElement; at !== null && at !== control; at = at.parentElement) {
        depth += 1;
    }
    return depth <= 3 ? control : this;
}

// IN THE PAGE: the way from the top of the element's document (or shadow root) down to it, each step with the
// attributes a selector may lean on and its place among its siblings of the same tag (element-locator.ts's PathStep).
// Self-contained: it is sent to the page as source.
function pathTo(element: Element): PathStep[] {
    // SAFETY: an element's root node is its document, or the shadow root it lives in; both hold children.
    const root = element.getRootNode() as Document | ShadowRoot;
    const KEPT = [`data-testid`, `data-test-id`, `data-test`, `data-qa`, `data-cy`, `name`, `aria-label`, `type`];
    const path: PathStep[] = [];
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
        const step: Element = at;
        const siblings = Array.from(step.parentElement?.children ?? root.children).filter((sibling) => sibling.localName === step.localName);
        const attributes: Record<string, string> = {};
        for (const name of KEPT) {
            const value = step.getAttribute(name);
            if (value !== null) {
                attributes[name] = value;
            }
        }
        path.unshift({ tag: step.localName, id: step.id || undefined, classes: Array.from(step.classList), attributes, nth: siblings.indexOf(step) + 1, ofType: siblings.length });
    }
    return path;
}

// IN THE PAGE: what a person reads on the element and what Playwright's other locators look at. Never a field's value:
// a password is on screen as dots and must stay that way in a chat. Self-contained: it is sent to the page as source.
function readingOf(element: Element, textMax: number) {
    const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
    const attribute = (name: string): string | undefined => element.getAttribute(name) ?? undefined;
    return {
        text: field ? undefined : (element instanceof HTMLElement ? element.innerText : (element.textContent ?? ``)).slice(0, textMax * 4),
        label: field ? element.labels?.[0]?.innerText : undefined,
        placeholder: attribute(`placeholder`),
        alt: attribute(`alt`),
        title: attribute(`title`),
        testId: attribute(`data-testid`) ?? attribute(`data-test`),
    };
}

// IN THE PAGE, `this` the element picked: its tag, rectangle and reading, and the selector, built where its matches can
// be counted. Self-contained, and handed its helpers because the page cannot import them.
function factsOf(this: Element, select: typeof selectorFor, path: typeof pathTo, reading: typeof readingOf, textMax: number) {
    // SAFETY: an element's root node is its document, or the shadow root it lives in; both can be queried.
    const root = this.getRootNode() as Document | ShadowRoot;
    const rect = this.getBoundingClientRect();
    return {
        ...reading(this, textMax),
        selector: select(path(this), (selector) => root.querySelectorAll(selector).length),
        tag: this.localName,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    };
}

// What factsOf hands back, read as the page's word rather than trusted.
const FactsSchema = z.object({
    selector: z.string(),
    tag: z.string(),
    text: z.string().optional(),
    label: z.string().optional(),
    placeholder: z.string().optional(),
    alt: z.string().optional(),
    title: z.string().optional(),
    testId: z.string().optional(),
    rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
});
type Facts = z.infer<typeof FactsSchema>;

// The function the page runs: factsOf with the selector builder inlined, since a page's CSP may refuse `new Function`
// while a call made over CDP is not held to it.
const FACTS_IN_PAGE = `function (textMax) { return (${String(factsOf)}).call(this, ${String(selectorFor)}, ${String(pathTo)}, ${String(readingOf)}, textMax); }`;

// What the main frame says of itself, in one read: its viewport in CSS px, title and address.
const VIEWPORT_IN_PAGE = `[innerWidth, innerHeight, document.title, location.href]`;
const ViewportSchema = z.tuple([z.number(), z.number(), z.string(), z.string()]);

// The main frame's viewport, title and address; undefined mid-navigation or once the page is gone.
const readViewport = async (session: CDPSession): Promise<{ readonly viewport: PictureSize; readonly title: string; readonly url: string } | undefined> => {
    // allow(silent-catch): a page mid-navigation or closed has no viewport to read, which undefined says to every caller.
    const read = await session.send("Runtime.evaluate", { expression: VIEWPORT_IN_PAGE, returnByValue: true }).catch(() => undefined);
    const parsed = ViewportSchema.safeParse(read?.result.value);
    return parsed.success ? { viewport: { width: parsed.data[0], height: parsed.data[1] }, title: parsed.data[2], url: parsed.data[3] } : undefined;
};

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

// The page's own rectangle for a part of the picture: the picture is the viewport, so it is the same share of it.
const pageRectOf = (rect: PictureRect, picture: PictureSize, viewport: PictureSize): PictureRect => {
    const sx = viewport.width / picture.width;
    const sy = viewport.height / picture.height;
    return { x: rect.x * sx, y: rect.y * sy, width: rect.width * sx, height: rect.height * sy };
};

// The bounding rectangle of a CDP quad (four corners, x and y each).
const quadRect = (quad: readonly number[]): PictureRect | undefined => {
    const xs = quad.filter((_, index) => index % 2 === 0);
    const ys = quad.filter((_, index) => index % 2 === 1);
    if (xs.length < 4 || ys.length < 4) {
        return undefined;
    }
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};

const rounded = (rect: PictureRect): PictureRect => ({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });

// The element's border box in the main frame's viewport, which is what CDP's box model is in even for an element in a
// frame; the page's own rectangle where it has none (display: contents), right only in the main frame.
const boundsOf = async (session: CDPSession, backendNodeId: number, facts: Facts): Promise<PictureRect> => {
    // allow(silent-catch): an element with no box of its own (display: contents) falls back to the page's own rectangle.
    const model = await session.send("DOM.getBoxModel", { backendNodeId }).catch(() => undefined);
    return rounded((model === undefined ? undefined : quadRect(model.model.border)) ?? facts.rect);
};

// Chromium's role and accessible name for the node, as a screen reader is told them; nothing for a node the tree
// leaves out (a bare div).
const accessibleOf = async (session: CDPSession, backendNodeId: number): Promise<{ readonly role: string | undefined; readonly name: string | undefined }> => {
    // allow(silent-catch): a node the accessibility tree cannot read is named by its tag and text instead, which the answer still has.
    const tree = await session.send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: false }).catch(() => undefined);
    const node = tree?.nodes.find((candidate) => candidate.backendDOMNodeId === backendNodeId) ?? tree?.nodes[0];
    if (node === undefined || node.ignored) {
        return { role: undefined, name: undefined };
    }
    const value = z.string().optional().catch(undefined);
    return { role: value.parse(node.role?.value), name: foldText(value.parse(node.name?.value)) };
};

// The address of the frame a node is in, when that is not the page itself.
const frameOf = async (session: CDPSession, frameId: string): Promise<string | undefined> => {
    // allow(silent-catch): a frame tree that cannot be read leaves the frame unsaid; the element itself is still answered.
    const tree = await session.send("Page.getFrameTree").catch(() => undefined);
    if (tree === undefined || tree.frameTree.frame.id === frameId) {
        return undefined;
    }
    type Tree = (typeof tree)["frameTree"];
    const find = (at: Tree): string | undefined =>
        at.frame.id === frameId ? at.frame.url : (at.childFrames ?? []).reduce<string | undefined>((found, child) => found ?? find(child), undefined);
    return find(tree.frameTree);
};

const cut = (text: string | undefined): string | undefined => {
    const folded = foldText(text);
    return folded === undefined || folded.length <= TEXT_MAX ? folded : `${folded.slice(0, TEXT_MAX - 1).trimEnd()}…`;
};

// The answer's element from what the page, its accessibility tree and its box model said; only what is known is set.
const describe = (facts: Facts, accessible: { readonly role: string | undefined; readonly name: string | undefined }, bounds: PictureRect, frame: string | undefined): InspectedElement => {
    const element: InspectedElement = { tag: facts.tag, selector: facts.selector, locator: locatorFor({ ...facts, ...accessible }, facts.selector), bounds };
    const text = cut(facts.text);
    for (const [key, value] of [
        [`role`, accessible.role],
        [`name`, accessible.name],
        [`text`, text],
        [`frame`, frame],
    ] as const) {
        if (value !== undefined) {
            element[key] = value;
        }
    }
    return element;
};

let groups = 0;

// The element at a point of the picture, on the page `session` is attached to; the page's address, title and viewport
// whatever it found. Never throws: a page mid-navigation, or gone, answers with no element.
export const inspectAt = async (session: CDPSession, x: number, y: number, picture: PictureSize): Promise<Inspection> => {
    const read = await readViewport(session);
    const answer: Inspection = { url: read?.url ?? ``, title: read?.title ?? ``, viewport: read?.viewport ?? { width: 0, height: 0 } };
    const { viewport } = answer;
    if (viewport.width <= 0 || viewport.height <= 0 || picture.width <= 0 || picture.height <= 0) {
        return answer;
    }
    const point = pageRectOf({ x, y, width: 0, height: 0 }, picture, viewport);
    const element = await elementAt(session, clamp(Math.round(point.x), 0, viewport.width - 1), clamp(Math.round(point.y), 0, viewport.height - 1));
    if (element !== undefined) {
        answer.element = element;
    }
    return answer;
};

// The element at a point in the page's CSS px, raised to the control holding it; undefined where there is none.
const elementAt = async (session: CDPSession, x: number, y: number): Promise<InspectedElement | undefined> => {
    groups += 1;
    const objectGroup = `intentic-point-${groups}`;
    try {
        const hit = await session.send("DOM.getNodeForLocation", { x, y, includeUserAgentShadowDOM: false, ignorePointerEventsNone: false });
        const { object } = await session.send("DOM.resolveNode", { backendNodeId: hit.backendNodeId, objectGroup });
        if (object.objectId === undefined) {
            return undefined;
        }
        const control = await session.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: String(controlOf), objectGroup });
        const objectId = control.result.objectId ?? object.objectId;
        const [{ node }, read] = await Promise.all([
            session.send("DOM.describeNode", { objectId }),
            session.send("Runtime.callFunctionOn", { objectId, functionDeclaration: FACTS_IN_PAGE, arguments: [{ value: TEXT_MAX }], returnByValue: true, objectGroup }),
        ]);
        const parsed = FactsSchema.safeParse(read.result.value);
        if (!parsed.success) {
            return undefined;
        }
        const facts = parsed.data;
        const [accessible, bounds, frame] = await Promise.all([
            accessibleOf(session, node.backendNodeId),
            boundsOf(session, node.backendNodeId, facts),
            frameOf(session, hit.frameId),
        ]);
        return describe(facts, accessible, bounds, frame);
    } catch {
        // allow(silent-catch): no node at the point, or the page navigated mid-read; the answer is that there is none.
        return undefined;
    } finally {
        // allow(silent-catch): a page gone takes its objects with it; there is nothing left to release.
        void session.send("Runtime.releaseObjectGroup", { objectGroup }).catch(() => undefined);
    }
};

// A still of part of the picture taken from the page itself, for a picture with no display behind it (the frames
// path): Chromium's compositor output for that CSS rectangle, as PNG.
export const captureFromPage = async (session: CDPSession, rect: PictureRect, picture: PictureSize): Promise<Buffer | undefined> => {
    const read = await readViewport(session);
    if (read === undefined || picture.width <= 0 || picture.height <= 0) {
        return undefined;
    }
    const clip = pageRectOf(rect, picture, read.viewport);
    const shot = await session
        .send("Page.captureScreenshot", { format: `png`, clip: { ...clip, scale: 1 }, captureBeyondViewport: false })
        // allow(silent-catch): a page that closes or navigates under the grab gives no still, which the answer says by having none.
        .catch(() => undefined);
    return shot === undefined ? undefined : Buffer.from(shot.data, `base64`);
};

// A display rectangle for part of the picture, when the picture is `region` of a display: the same share of it, kept
// inside it and at least two pixels each way, which is what a grab can take.
export const displayRectOf = <R extends PictureRect>(region: R, rect: PictureRect, picture: PictureSize): R => {
    const sx = region.width / picture.width;
    const sy = region.height / picture.height;
    const x = clamp(Math.round(rect.x * sx), 0, region.width - 2);
    const y = clamp(Math.round(rect.y * sy), 0, region.height - 2);
    return {
        ...region,
        x: region.x + x,
        y: region.y + y,
        width: clamp(Math.round(rect.width * sx), 2, region.width - x),
        height: clamp(Math.round(rect.height * sy), 2, region.height - y),
    };
};

// One CDP session per page this socket's person points at, opened on the first point and closed with the page or the
// socket: a session of its own, so nothing the view or the agent attached is touched.
export interface Pointer {
    readonly session: (page: Page) => Promise<CDPSession | undefined>;
    readonly stop: () => Promise<void>;
}

export const createPointer = (context: BrowserContext): Pointer => {
    const sessions = new Map<Page, Promise<CDPSession | undefined>>();
    const drop = (page: Page): void => {
        const open = sessions.get(page);
        sessions.delete(page);
        // allow(silent-catch): detaching from a page already gone.
        void open?.then((session) => session?.detach()).catch(() => undefined);
    };
    return {
        session: (page) => {
            const known = sessions.get(page);
            if (known !== undefined) {
                return known;
            }
            // allow(silent-catch): a page closing as it is pointed at has nothing to inspect; the answer says none.
            const opened = context.newCDPSession(page).catch(() => undefined);
            sessions.set(page, opened);
            page.once(`close`, () => drop(page));
            return opened;
        },
        stop: async () => {
            for (const page of sessions.keys()) {
                drop(page);
            }
        },
    };
};
