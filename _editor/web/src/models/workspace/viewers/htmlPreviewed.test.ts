import "@intentic/testing/dom";
import { htmlPreviewed, setHtmlPreviewed } from "./htmlPreviewed";

const FACE = { daemonUrl: `http://127.0.0.1:47201`, token: `t`, id: `w1`, name: `site`, path: `/home/me/site` };

afterEach(() => {
    delete window.__INTENTIC_LOCAL__;
});

it(`shows a page's source first in a workspace and the page first in a browser's tab, and what was asked of either`, () => {
    expect(htmlPreviewed(`a.html`)).toBe(false);
    setHtmlPreviewed(`a.html`, true);
    expect(htmlPreviewed(`a.html`)).toBe(true);
    window.__INTENTIC_LOCAL__ = { ...FACE, tab: true };
    expect(htmlPreviewed(`b.html`)).toBe(true);
    setHtmlPreviewed(`b.html`, false);
    expect(htmlPreviewed(`b.html`)).toBe(false);
});
