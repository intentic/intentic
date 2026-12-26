import "@intentic/testing/dom";
import { stubGlobal } from "@intentic/testing/bun";

// The desktop app's webview drops a `target="_blank"` press without telling the app anything (WebView2 raises its
// new-window event for `window.open` and a named target, and for `_blank` raises nothing). These pin the substitution
// that makes those links leave the app again, and pin that nothing else on the page is touched.

interface Desktop {
    version: string;
    installId: string;
    update: string | null;
}

const asApp = (desktop: Desktop | undefined): void => {
    (window as Window & { __INTENTIC_DESKTOP__?: Desktop }).__INTENTIC_DESKTOP__ = desktop;
};

// Installed once for the whole file, as it is in a window: the listener it adds has no removal and outlives any test.
asApp({ version: `1.275.0`, installId: `i-1`, update: null });
const { installDesktopLinks } = await import("./desktop");
installDesktopLinks();

const opened: string[] = [];

const linkOnPage = (attributes: Record<string, string>, child: Node = document.createTextNode(`link`)): HTMLAnchorElement => {
    const link = document.createElement(`a`);
    for (const [name, value] of Object.entries(attributes)) {
        link.setAttribute(name, value);
    }
    link.append(child);
    document.body.append(link);
    return link;
};

// Whether the press was answered here rather than left to the webview.
const press = (target: EventTarget, modifiers: MouseEventInit = {}): boolean => {
    const event = new window.MouseEvent(`click`, { bubbles: true, cancelable: true, button: 0, ...modifiers });
    target.dispatchEvent(event);
    return event.defaultPrevented;
};

const contextMenu = (target: EventTarget): boolean => {
    const event = new window.MouseEvent(`contextmenu`, { bubbles: true, cancelable: true, button: 2 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
};

// Stubbed rather than spied on: the DOM shim carries `open` as an accessor, and a spy cannot stand in for one.
stubGlobal(`open`, (url: string | URL | undefined) => {
    opened.push(String(url));
    return null;
});

afterEach(() => {
    opened.length = 0;
    window.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
});

const DOCS = `https://intentic.dev/docs/`;
const HERE = window.location.origin;

// Ctrl and Shift too: the app's opener plugin takes those presses in its own listener and hands them to a command no
// window of the app may call, so unanswered they die with nothing on screen. The app's own origin is not special.
test.each<[string, Record<string, string>, MouseEventInit, string]>([
    [
        `a new-tab link`,
        { href: `https://claude.ai/oauth/authorize?state=abc`, target: `_blank`, rel: `noopener` },
        {},
        `https://claude.ai/oauth/authorize?state=abc`,
    ],
    [`a new-tab link to this app`, { href: `/sandbox/agent`, target: `_blank` }, {}, `${HERE}/sandbox/agent`],
    [`ctrl-click`, { href: DOCS }, { ctrlKey: true }, DOCS],
    [`shift-click`, { href: `/agents` }, { shiftKey: true }, `${HERE}/agents`],
])("%s is re-issued as the one shape the app hears, wherever inside it the press lands", (_what, attributes, modifiers, address) => {
    const icon = document.createElement(`span`);
    linkOnPage(attributes, icon);
    expect(press(icon, modifiers)).toBe(true);
    expect(opened).toEqual([address]);
});

test.each<[string, Record<string, string>, MouseEventInit]>([
    [`this window's own navigation`, { href: `/sandbox/agent` }, {}],
    [`a _self target`, { href: `/sandbox/agent`, target: `_self` }, {}],
    [`a download`, { href: `/api/export.zip`, target: `_blank`, download: `export.zip` }, {}],
    [`a named target, which the webview hands the app itself`, { href: DOCS, target: `preview` }, {}],
    [`cmd-click, which the plugin ignores too`, { href: DOCS }, { metaKey: true }],
])("%s is left exactly as it was", (_what, attributes, modifiers) => {
    expect(press(linkOnPage(attributes), modifiers)).toBe(false);
    expect(opened).toEqual([]);
});

// The native menu on the app's own navigation offers browser things that do nothing here; anywhere useful it stays.
test.each<[boolean, Record<string, string>]>([
    [true, { href: `/workspace` }],
    [true, { href: `#/device` }],
    [true, { href: `intentic://local?do=open-folder` }],
    [false, { href: DOCS }],
    [false, { href: `mailto:help@example.com` }],
    [false, { href: `blob:${HERE}/document` }],
    [false, { href: `/api/export.zip`, download: `export.zip` }],
    [false, {}],
])("suppresses the native menu: %s, on %o", (suppressed, attributes) => {
    const icon = document.createElementNS(`http://www.w3.org/2000/svg`, `svg`);
    linkOnPage(attributes, icon);
    expect(contextMenu(icon)).toBe(suppressed);
});

test("a text field inside an internal link keeps its native menu, as everything outside a link does", () => {
    const field = document.createElement(`input`);
    linkOnPage({ href: `#/workspace` }, field);
    expect([contextMenu(field), contextMenu(document.body), contextMenu(document)]).toEqual([false, false, false]);
});

test("selected link text keeps its native Copy action, and a selection elsewhere does not bring the menu back", () => {
    const link = linkOnPage({ href: `#/workspace` });
    window.getSelection()?.selectAllChildren(link);
    expect(contextMenu(link)).toBe(false);
    window.getSelection()?.selectAllChildren(linkOnPage({ href: DOCS }));
    expect(contextMenu(link)).toBe(true);
});

test("a custom menu gets first refusal", () => {
    const custom = linkOnPage({ href: `/workspace` });
    const taken: boolean[] = [];
    custom.addEventListener(`contextmenu`, (event) => taken.push(event.defaultPrevented));
    contextMenu(custom);
    expect(taken).toEqual([false]);
});
