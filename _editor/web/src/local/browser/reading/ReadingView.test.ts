// A page read as a document: what the app hands over is drawn, how far it is read is said back, and links go on through the app.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, reactive } from "vue";
import type { LocalBrowserHost, LocalBrowserSource, LocalBrowserTab } from "../../../app/environments/localHost";
import ReadingView from "./ReadingView.vue";

const LINE = `The tide comes in twice a day, and twice a day the harbour is another place, as whoever forgot a rope finds out. `;
const url = `https://harbour.example/tides`;
const markdown = (title: string, rest = ``): string => `# ${title}\n\n${LINE.repeat(3)}\n\n${rest}`;

let app: App | undefined;
beforeEach(() => {
    jest.spyOn(console, `warn`).mockImplementation(() => {});
});
afterEach(() => {
    app?.unmount();
    document.body.replaceChildren();
    jest.restoreAllMocks();
});

const mount = async (source: (id: number) => Promise<LocalBrowserSource | undefined>, more: Partial<LocalBrowserTab> = {}) => {
    const asked: Parameters<LocalBrowserHost[`act`]>[0][] = [];
    const opened: string[] = [];
    const tab = { id: 7, url, loading: false, back: false, forward: false, reading: { at: 0, here: true }, ...more } as LocalBrowserTab;
    const props = reactive({
        host: unstubbed<LocalBrowserHost>(`host`, {
            act: async (act) => void asked.push(act),
            readingSource: source,
            readingPicture: async () => undefined,
        }),
        tab,
        onOpenTab: (at: string) => void opened.push(at),
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(ReadingView, props) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    const link = (words: string): HTMLAnchorElement | undefined => [...place.querySelectorAll(`a`)].find((one) => one.textContent === words);
    return { asked, opened, place, props, link };
};

it(`draws what the page said, and tells the app what it is called`, async () => {
    const { asked, place } = await mount(async () => ({ url, kind: `markdown`, text: markdown(`High water`, `- one\n- two`) }));
    await waitFor(() => expect(place.querySelector(`h1`)?.textContent).toBe(`High water`));
    expect(place.querySelectorAll(`article li`)).toHaveLength(2);
    expect(asked).toEqual([{ do: `readTo`, id: 7, url, at: 0, title: `High water` }]);
});

it.each([
    [`nothing to read in it`, async (): Promise<LocalBrowserSource> => ({ url, kind: `html`, text: `<form><button>Send</button></form>` })],
    [`no source of it`, async () => undefined],
    [
        `an app that refuses`,
        async () => {
            throw new Error(`not allowed`);
        },
    ],
])(`shows the page again where there is %s`, async (_why, source) => {
    const { asked } = await mount(source);
    await waitFor(() => expect(asked).toEqual([{ do: `read`, id: 7, on: false }]));
});

it(`goes on through a link as a document, and into a tab of its own where that is asked`, async () => {
    const { asked, opened, place, link } = await mount(async () => ({ url, kind: `markdown`, text: markdown(`High water`, `[Ports](/ports)`) }));
    await waitFor(() => expect(link(`Ports`)?.href).toBe(`https://harbour.example/ports`));
    link(`Ports`)?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(opened).toEqual([`https://harbour.example/ports`]);
    const press = new MouseEvent(`click`, { bubbles: true, cancelable: true });
    link(`Ports`)?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(asked.at(-1)).toEqual({ do: `readLink`, id: 7, url: `https://harbour.example/ports` });
    expect(place.querySelector(`h1`)?.textContent).toBe(`High water`);
});

it(`keeps to a place in the document for a link to one, however it is written`, async () => {
    const text = `<html><body><article><h2 id="a b">Datum</h2><p>${LINE.repeat(5)}</p><p>${LINE.repeat(5)}<a href="#datum">down</a><a href="#%E0%A4%A">odd</a></p><h2 id="datum">The datum</h2><p>${LINE.repeat(5)}</p></article></body></html>`;
    const scrolled = jest.fn();
    HTMLElement.prototype.scrollIntoView = scrolled;
    const { asked, link } = await mount(async () => ({ url, kind: `html`, text }));
    await waitFor(() => expect(link(`down`)?.href).toBe(`${url}#datum`));
    link(`down`)?.click();
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(asked.some((act) => act.do === `readLink`)).toBe(false);
    // One no part is named by is the site's to know.
    link(`odd`)?.click();
    expect(asked.at(-1)?.do).toBe(`readLink`);
});

it(`draws the document the tab went on to, never one that came late`, async () => {
    const late = Promise.withResolvers<LocalBrowserSource>();
    const sources = [late.promise, Promise.resolve<LocalBrowserSource>({ url: `${url}/2`, kind: `markdown`, text: markdown(`Second`) })];
    const { props, place } = await mount(async () => sources.shift());
    props.tab = { ...props.tab, url: `${url}/2` };
    await waitFor(() => expect(place.querySelector(`h1`)?.textContent).toBe(`Second`));
    late.resolve({ url, kind: `markdown`, text: markdown(`First`) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(place.querySelector(`h1`)?.textContent).toBe(`Second`);
});
