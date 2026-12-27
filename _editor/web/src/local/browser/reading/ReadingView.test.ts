import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { realYield, waitFor } from "@intentic/testing/bun";
import { reactive } from "vue";
import type { LocalBrowserHost, LocalBrowserSource, LocalBrowserTab } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import ReadingView from "./ReadingView.vue";

// A page read as a document: what the app hands over is drawn, and links go on through the app.

const LINE = `The tide comes in twice a day, and twice a day the harbour is another place, as whoever forgot a rope finds out. `;
const url = `https://harbour.example/tides`;
const markdown = (title: string, rest = ``) => ({ url, kind: `markdown`, text: `# ${title}\n\n${LINE.repeat(3)}\n\n${rest}` }) as const;

const mount = mounting();
beforeEach(() => jest.spyOn(console, `warn`).mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

const reading = (source: () => Promise<LocalBrowserSource | undefined>) => {
    const asked: Parameters<LocalBrowserHost[`act`]>[0][] = [];
    const opened: string[] = [];
    const tab: LocalBrowserTab = { id: 7, url, loading: false, back: false, forward: false, reading: { at: 0, here: true } };
    const props = reactive({
        host: unstubbed<LocalBrowserHost>(`host`, {
            act: async (act) => void asked.push(act),
            readingSource: source,
            readingPicture: async () => undefined,
        }),
        tab,
        onOpenTab: (at: string) => void opened.push(at),
    });
    const place = mount(ReadingView, props);
    const title = () => place.querySelector(`h1`)?.textContent;
    const link = (words: string): HTMLAnchorElement | undefined => [...place.querySelectorAll(`a`)].find((one) => one.textContent === words);
    return { asked, opened, title, props, link };
};

it.each([
    [`nothing to read in it`, () => Promise.resolve({ url, kind: `html`, text: `<form><button>Send</button></form>` } as const)],
    [`no source of it`, () => Promise.resolve(undefined)],
    [`an app that refuses`, () => Promise.reject(new Error(`not allowed`))],
])(`shows the page again where there is %s`, async (_why, source) => {
    const { asked } = reading(source);
    await waitFor(() => expect(asked).toEqual([{ do: `read`, id: 7, on: false }]));
});

it(`goes on through a link as a document, into a tab of its own where that is asked, and stays for a place in this one`, async () => {
    const scrolled = jest.spyOn(HTMLElement.prototype, `scrollIntoView`).mockImplementation(() => {});
    const text = `<article><h1>High water</h1><p>${LINE.repeat(9)}</p><p>${LINE.repeat(9)}<a href="#datum">down</a> <a href="#%E0%A4%A">odd</a> <a href="/ports">Ports</a></p><h2 id="datum">The datum</h2><p>${LINE.repeat(9)}</p></article>`;
    const { asked, opened, link } = reading(async () => ({ url, kind: `html`, text }));
    await waitFor(() => expect(link(`Ports`)?.href).toBe(`https://harbour.example/ports`));
    link(`Ports`)?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(opened).toEqual([`https://harbour.example/ports`]);

    const press = new MouseEvent(`click`, { bubbles: true, cancelable: true });
    link(`Ports`)?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(asked.at(-1)).toEqual({ do: `readLink`, id: 7, url: `https://harbour.example/ports` });

    link(`down`)?.click();
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(asked.filter((act) => act.do === `readLink`)).toHaveLength(1);
    // One no part is named by is the site's to know.
    link(`odd`)?.click();
    expect(asked.filter((act) => act.do === `readLink`)).toHaveLength(2);
});

it(`draws the document the tab went on to, never one that came late`, async () => {
    const late = Promise.withResolvers<LocalBrowserSource>();
    const sources = [late.promise, Promise.resolve({ ...markdown(`Second`), url: `${url}/2` })];
    const { props, title } = reading(async () => sources.shift());
    props.tab = { ...props.tab, url: `${url}/2` };
    await waitFor(() => expect(title()).toBe(`Second`));
    late.resolve(markdown(`First`));
    await realYield();
    expect(title()).toBe(`Second`);
});

it(`says how many places the words looked for stand at, and selects the one shown once that is over`, async () => {
    const { asked, props } = reading(async () => markdown(`High water`, `The **ti**de, and the *Tidé* again.`));
    const found = () => asked.filter((one) => one.do === `found`);
    await waitFor(() => expect(document.querySelector(`h1`)).not.toBeNull());
    await realYield();
    props.tab = { ...props.tab, find: { text: `tide`, open: true, at: 0 } };
    await waitFor(() => expect(found()).toEqual([{ do: `found`, id: 7, count: 5, at: 1 }]));
    // As the app has it from there on: the last one, which is written in two letters more than were looked for.
    props.tab = { ...props.tab, find: { text: `tide`, open: true, count: 5, at: 5 } };
    await realYield();
    props.tab = { ...props.tab, find: { text: `tide`, open: false, count: 5, at: 5 } };
    await waitFor(() => expect(getSelection()?.toString()).toBe(`Tidé`));
    expect(found()).toHaveLength(1);
    // Looked for again it goes on from there, and not from the top.
    props.tab = { ...props.tab, find: { text: `tide`, open: true, count: 5, at: 5 } };
    await waitFor(() => expect(found().at(-1)).toEqual({ do: `found`, id: 7, count: 5, at: 5 }));
    expect(found()).toHaveLength(2);
    expect(document.activeElement?.matches(`[data-reading]`)).toBe(true);
});
