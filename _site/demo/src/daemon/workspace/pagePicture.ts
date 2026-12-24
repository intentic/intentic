import { refuse } from "@intentic/contract-serve";
import { PAGE_FALLBACK_THEMES, pageByItself, pageThemeCss } from "@intentic/sandbox-contract/text/pages";
import { bytesOf } from "./bytes";
import { carriedPage } from "./previewPage";

// GET /pages/picture: a web page's first screen, which the daemon has Chromium draw (agent/pages/picture). There is no
// browser to ask in here but the one showing the demo, so the page is handed to it inside an SVG, laid out at the
// daemon's own window size. An SVG drawn as a picture runs no script, so a page its scripts fill has none of that on it.

const SCREEN = { width: 800, height: 500 };

export const pagePicture = (url: URL): Response => {
    const path = url.searchParams.get(`path`) ?? ``;
    const bytes = bytesOf(path) ?? refuse(`not found`, 404);
    const appearance = url.searchParams.get(`appearance`) === `light` ? `light` : `dark`;
    const text = new TextDecoder().decode(bytes);
    const alone = pageByItself(text);
    const page = new DOMParser().parseFromString(carriedPage(path, alone), `text/html`);
    // Nested in an SVG a page has no canvas for its body's ground to fill, so the body is as tall as the window.
    // The page's own light and dark follow the reader's system inside a picture, so the look asked for is said outright.
    const themed = alone === text ? `` : pageThemeCss(PAGE_FALLBACK_THEMES[appearance], true);
    page.head.insertAdjacentHTML(`beforeend`, `<style>html{display:block;overflow:hidden}body{box-sizing:border-box;min-height:${SCREEN.height}px}${themed}</style>`);
    page.querySelectorAll(`script, link`).forEach((element) => element.remove());
    const markup = new XMLSerializer().serializeToString(page.documentElement);
    return new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${SCREEN.width}" height="${SCREEN.height}" viewBox="0 0 ${SCREEN.width} ${SCREEN.height}">` +
            `<rect width="100%" height="100%" fill="#fff"/><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`,
        { status: 200, headers: { "content-type": `image/svg+xml` } },
    );
};
