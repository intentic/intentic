import { type FrameUrls, MISSING_ATTRIBUTE, MISSING_URL, PAGE_ATTRIBUTE, resolveRef, rewriteCss, rewriteDocument, rewriteSrcset } from "./rewrite";

// The frame's bootstrap points a shared page's references at the files that came with it. Checked against real
// markup parsed by the DOM, since what matters is what the written page loads.

const files = new Set([`index.html`, `about.html`, `css/site.css`, `css/print.css`, `img/logo.png`, `img/logo@2x.png`, `fonts/a.woff2`, `docs/guide.pdf`, `docs/index.html`]);
const urls: FrameUrls = {
    url: (path) => (files.has(path) ? `blob:frame/${path}` : undefined),
    isPage: (path) => files.has(path) && path.endsWith(`.html`),
};

describe(`resolveRef`, () => {
    it(`resolves a reference against the file it is written in`, () => {
        expect(resolveRef(`index.html`, `img/logo.png`)).toEqual({ path: `img/logo.png`, hash: `` });
        expect(resolveRef(`css/site.css`, `../fonts/a.woff2?v=3`)).toEqual({ path: `fonts/a.woff2`, hash: `` });
        expect(resolveRef(`docs/index.html`, `/img/logo.png`)).toEqual({ path: `img/logo.png`, hash: `` });
        expect(resolveRef(`index.html`, `./about.html#team`)).toEqual({ path: `about.html`, hash: `#team` });
        expect(resolveRef(`index.html`, `docs/`)).toEqual({ path: `docs/index.html`, hash: `` });
        expect(resolveRef(`index.html`, `my%20file.png`)).toEqual({ path: `my file.png`, hash: `` });
    });

    it(`leaves references out of the set alone`, () => {
        for (const ref of [`https://example.com/a.png`, `//cdn.example.com/a.js`, `data:image/png;base64,AA`, `#top`, `mailto:a@b.c`, `javascript:void(0)`, ``, `../../up.png`]) {
            expect(resolveRef(`index.html`, ref)).toBeUndefined();
        }
    });
});

describe(`rewriting a page`, () => {
    it(`points src, href, srcset, poster and inline styles at the set's files`, () => {
        const doc = new DOMParser().parseFromString(
            `<!doctype html><html><head>
                <base href="https://elsewhere.example/">
                <link rel="stylesheet" href="css/site.css">
                <style>body { background: url('img/logo.png') }</style>
                <script src="https://cdn.example.com/lib.js"></script>
            </head><body>
                <img src="img/logo.png" srcset="img/logo.png 1x, img/logo@2x.png 2x">
                <div style="background-image: url(img/logo.png)"></div>
                <video poster="img/logo.png"></video>
                <a href="about.html#team">About</a>
                <a href="docs/guide.pdf">Guide</a>
                <a href="https://example.com/">Out</a>
                <a href="notes/missing.html">Missing</a>
                <img src="missing.png">
            </body></html>`,
            `text/html`,
        );
        rewriteDocument(doc, `index.html`, urls);

        expect(doc.querySelector(`base`)).toBeNull();
        expect(doc.querySelector(`link`)?.getAttribute(`href`)).toBe(`blob:frame/css/site.css`);
        expect(doc.querySelector(`style`)?.textContent).toContain(`url("blob:frame/img/logo.png")`);
        expect(doc.querySelector(`script`)?.getAttribute(`src`)).toBe(`https://cdn.example.com/lib.js`);
        const img = doc.querySelectorAll(`img`)[0];
        expect(img?.getAttribute(`src`)).toBe(`blob:frame/img/logo.png`);
        expect(img?.getAttribute(`srcset`)).toBe(`blob:frame/img/logo.png 1x, blob:frame/img/logo@2x.png 2x`);
        expect(doc.querySelector(`div`)?.getAttribute(`style`)).toContain(`url("blob:frame/img/logo.png")`);
        expect(doc.querySelector(`video`)?.getAttribute(`poster`)).toBe(`blob:frame/img/logo.png`);
        // A file the set lacks loads nothing, rather than an address under the share host.
        expect(doc.querySelectorAll(`img`)[1]?.getAttribute(`src`)).toBe(MISSING_URL);

        // A page of the set keeps its href and is marked, so a click renders it in the frame.
        const [about, guide, out, missing] = doc.querySelectorAll(`a`);
        expect(about?.getAttribute(`href`)).toBe(`about.html#team`);
        expect(about?.getAttribute(PAGE_ATTRIBUTE)).toBe(`about.html#team`);
        expect(guide?.getAttribute(`href`)).toBe(`blob:frame/docs/guide.pdf`);
        expect(out?.getAttribute(`href`)).toBe(`https://example.com/`);
        expect(out?.hasAttribute(PAGE_ATTRIBUTE)).toBe(false);
        expect(missing?.hasAttribute(MISSING_ATTRIBUTE)).toBe(true);
    });

    it(`rewrites a stylesheet relative to its own path, @import included`, () => {
        const css = `@import "print.css"; @import url(print.css); @font-face { src: url("../fonts/a.woff2") format("woff2") } .x { background: url(data:image/png;base64,AA) }`;
        const out = rewriteCss(css, `css/site.css`, urls);
        expect(out).toContain(`@import "blob:frame/css/print.css"`);
        expect(out).toContain(`url("blob:frame/css/print.css")`);
        expect(out).toContain(`url("blob:frame/fonts/a.woff2")`);
        expect(out).toContain(`url(data:image/png;base64,AA)`);
        expect(rewriteCss(`.y { background: url(gone.png) }`, `css/site.css`, urls)).toContain(`url("${MISSING_URL}")`);
    });

    it(`keeps a srcset's descriptors and the candidates it cannot place`, () => {
        expect(rewriteSrcset(`img/logo.png 480w, https://x.example/b.png 800w`, `index.html`, urls)).toBe(`blob:frame/img/logo.png 480w, https://x.example/b.png 800w`);
    });
});
