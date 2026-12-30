// Pointing a shared page's references at the files that came with it. The frame holds every file of the share as a
// blob: URL in its own (opaque) origin, so a page's `src="img/logo.png"` and its stylesheet's `url(../fonts/a.woff2)`
// are rewritten to those URLs before the page is written. A link to another page of the set keeps its href and is
// marked, so a click has the viewer draw that page the same way instead of navigating the frame to an address the host
// does not serve. A reference into the set that names a file the set lacks (a page shared without its folder) loads
// nothing rather than reaching the share host, which serves no file of a share under its own paths.

export interface FrameFile {
    readonly path: string;
    readonly type: string;
    readonly bytes: Uint8Array;
}

// What the viewer posts to the frame: the page to open (targetOf), and every file it may reach.
export interface FrameRender {
    readonly entry: string;
    readonly files: readonly FrameFile[];
}

// What the frame asks of the viewer when a link to another page of the set is followed.
export interface FrameRequest {
    readonly openPage: string;
}

// A reference resolved into the set: the file's path, and the `#fragment` it carried.
export interface Resolved {
    readonly path: string;
    readonly hash: string;
}

// A page of the set and the section of it a link names, as one address (`docs/a.html#setup`): a `#` of the file's own
// name is escaped in it.
export const targetOf = (path: string, hash = ``): string => `${path.replaceAll(`%`, `%25`).replaceAll(`#`, `%23`)}${hash}`;

export const splitTarget = (target: string): Resolved => {
    const at = target.indexOf(`#`);
    const path = at === -1 ? target : target.slice(0, at);
    return { path: path.replaceAll(`%23`, `#`).replaceAll(`%25`, `%`), hash: at === -1 ? `` : target.slice(at) };
};

// The attribute a link to another page of the set is marked with.
export const PAGE_ATTRIBUTE = `data-intentic-page`;

// The attribute a link to a file the set lacks is marked with: a click on it does nothing.
export const MISSING_ATTRIBUTE = `data-intentic-missing`;

// What a reference to a file the set lacks loads instead: an empty resource, in the frame's own CSP.
export const MISSING_URL = `data:,`;

const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

// Where `ref`, written in the file at `from`, points inside the set; undefined for a reference that leaves it (another
// site, a data: URL, a fragment of this page) or climbs above its root.
export const resolveRef = (from: string, ref: string): Resolved | undefined => {
    const trimmed = ref.trim();
    if (trimmed === `` || trimmed.startsWith(`#`) || trimmed.startsWith(`//`) || SCHEME.test(trimmed)) {
        return undefined;
    }
    const hashAt = trimmed.indexOf(`#`);
    const hash = hashAt === -1 ? `` : trimmed.slice(hashAt);
    const beforeHash = hashAt === -1 ? trimmed : trimmed.slice(0, hashAt);
    const queryAt = beforeHash.indexOf(`?`);
    const target = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
    if (target === ``) {
        return undefined;
    }
    let decoded: string;
    try {
        decoded = decodeURIComponent(target);
    } catch {
        // a malformed escape names no file of the set; the reference is left as written.
        return undefined;
    }
    // A root-relative reference means the set's root: the shared folder is the site.
    const base = decoded.startsWith(`/`) ? [] : from.split(`/`).slice(0, -1);
    const parts = [...base];
    for (const segment of decoded.split(`/`)) {
        if (segment === `` || segment === `.`) {
            continue;
        }
        if (segment === `..`) {
            if (parts.length === 0) {
                return undefined;
            }
            parts.pop();
            continue;
        }
        parts.push(segment);
    }
    // A reference to a folder means its index page.
    const path = parts.join(`/`);
    return path === `` ? undefined : { path: target.endsWith(`/`) ? `${path}/index.html` : path, hash };
};

export const isHtmlPath = (path: string, type?: string): boolean =>
    type === `text/html` || type === `application/xhtml+xml` || /\.x?html?$/iu.test(path);

export const isCssPath = (path: string, type?: string): boolean => type === `text/css` || /\.css$/iu.test(path);

// What the rewriters ask for: the address that serves a file of the set (undefined when the set has no such file),
// and whether it is a page, which a link renders rather than navigates to.
export interface FrameUrls {
    readonly url: (path: string) => string | undefined;
    readonly isPage: (path: string) => boolean;
}

// A reference's value as the address of the file it names (MISSING_URL for one the set lacks), or undefined to leave
// a reference out of the set as written.
const swapRef = (value: string | null, from: string, urls: FrameUrls): string | undefined => {
    const hit = value === null ? undefined : resolveRef(from, value);
    if (hit === undefined) {
        return undefined;
    }
    const url = urls.url(hit.path);
    return url === undefined ? MISSING_URL : `${url}${hit.hash}`;
};

// `url(...)` in any of its three spellings, and `@import "..."`, whose url() form the first pattern already covers.
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gu;
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gu;

// A stylesheet's references, rewritten relative to the file the stylesheet is (or is written in).
export const rewriteCss = (css: string, from: string, urls: FrameUrls): string =>
    css
        .replace(CSS_URL, (whole, double?: string, single?: string, bare?: string) => {
            const url = swapRef(double ?? single ?? bare ?? ``, from, urls);
            return url === undefined ? whole : `url("${url}")`;
        })
        .replace(CSS_IMPORT, (whole, double?: string, single?: string) => {
            const url = swapRef(double ?? single ?? ``, from, urls);
            return url === undefined ? whole : `@import "${url}"`;
        });

// `srcset`'s candidates: a URL, then an optional width or density, comma-separated.
export const rewriteSrcset = (srcset: string, from: string, urls: FrameUrls): string =>
    srcset
        .split(`,`)
        .map((candidate) => {
            const [ref = ``, ...descriptor] = candidate.trim().split(/\s+/u);
            const url = swapRef(ref, from, urls);
            return url === undefined ? candidate.trim() : [url, ...descriptor].join(` `);
        })
        .join(`, `);

// Attributes that load a resource, by the elements that carry them.
const SOURCE_ATTRIBUTES: readonly (readonly [string, string])[] = [
    [`img, script, iframe, frame, audio, video, source, track, embed, input`, `src`],
    [`link`, `href`],
    [`video`, `poster`],
    [`object`, `data`],
    [`image, use, feImage`, `href`],
    [`image, use, feImage`, `xlink:href`],
];

// The resource attributes of every element `selector` matches, re-pointed at the set's files.
const rewriteSources = (doc: Document, from: string, urls: FrameUrls): void => {
    for (const [selector, attribute] of SOURCE_ATTRIBUTES) {
        for (const element of doc.querySelectorAll(selector)) {
            const url = swapRef(element.getAttribute(attribute), from, urls);
            if (url !== undefined) {
                element.setAttribute(attribute, url);
            }
        }
    }
    for (const element of doc.querySelectorAll(`img[srcset], source[srcset]`)) {
        element.setAttribute(`srcset`, rewriteSrcset(element.getAttribute(`srcset`) ?? ``, from, urls));
    }
};

const rewriteStyles = (doc: Document, from: string, urls: FrameUrls): void => {
    for (const element of doc.querySelectorAll(`[style]`)) {
        element.setAttribute(`style`, rewriteCss(element.getAttribute(`style`) ?? ``, from, urls));
    }
    for (const style of doc.querySelectorAll(`style`)) {
        style.textContent = rewriteCss(style.textContent ?? ``, from, urls);
    }
};

// A link to another page is marked and keeps its href; a link to any other file of the set gets that file's address;
// a link to a file the set lacks is marked as missing.
const rewriteLinks = (doc: Document, from: string, urls: FrameUrls): void => {
    for (const link of doc.querySelectorAll(`a[href], area[href]`)) {
        const hit = resolveRef(from, link.getAttribute(`href`) ?? ``);
        if (hit === undefined) {
            continue;
        }
        if (urls.isPage(hit.path)) {
            link.setAttribute(PAGE_ATTRIBUTE, targetOf(hit.path, hit.hash));
            continue;
        }
        const url = urls.url(hit.path);
        if (url === undefined) {
            link.setAttribute(MISSING_ATTRIBUTE, ``);
            continue;
        }
        link.setAttribute(`href`, `${url}${hit.hash}`);
    }
};

// Rewrites a parsed page in place: every reference to a file of the set, its inline styles, and its links to other
// pages of the set (marked with PAGE_ATTRIBUTE, href kept). `from` is the page's own path in the set.
export const rewriteDocument = (doc: Document, from: string, urls: FrameUrls): void => {
    // A <base> would re-point every relative reference this leaves alone; the set is the page's base now.
    for (const base of doc.querySelectorAll(`base`)) {
        base.remove();
    }
    rewriteSources(doc, from, urls);
    rewriteStyles(doc, from, urls);
    rewriteLinks(doc, from, urls);
};
