import "@intentic/testing/dom";
import { ref } from "vue";

const mobile = ref(false);
jest.doMock("@intentic/ui", () => ({ useDevice: () => ({ mobile }) }));
const { htmlPreviewed, setHtmlPreviewed } = await import("./htmlPreviewed");

const FACE = { daemonUrl: `http://127.0.0.1:47201`, token: `t`, id: `w1`, name: `site`, path: `/home/me/site` };

afterEach(() => {
    delete window.__INTENTIC_LOCAL__;
    mobile.value = false;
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

it(`shows the page first on a phone, where a file is opened to be read`, () => {
    mobile.value = true;
    expect(htmlPreviewed(`c.html`)).toBe(true);
    setHtmlPreviewed(`c.html`, false);
    expect(htmlPreviewed(`c.html`)).toBe(false);
});
