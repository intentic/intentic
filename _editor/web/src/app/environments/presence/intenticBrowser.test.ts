import { freshImport } from "@intentic/testing/bun";
import { DESKTOP_APP, desktopPages } from "../../../testing/desktopPages";

const page = desktopPages();
const load = () => freshImport<typeof import("./intenticBrowser")>("./intenticBrowser", import.meta.url);
const SEARCH = { id: `search`, icon: `search`, label: `Search`, on: false };

test("the browser is told what this page has on its bar, and only one that has a bar", async () => {
    const { announceBrowserBar } = await load();
    const told = (app: object | undefined) => {
        const links = page({ __INTENTIC_DESKTOP__: app });
        announceBrowserBar([SEARCH]);
        return links().map((link) => JSON.parse(new URL(link).searchParams.get(`items`) ?? ``));
    };
    expect(told({ ...DESKTOP_APP, inBrowser: true, pageBar: true })).toEqual([[SEARCH]]);
    expect([undefined, DESKTOP_APP, { ...DESKTOP_APP, inBrowser: true }, { ...DESKTOP_APP, pageBar: true }].flatMap(told)).toEqual([]);
});

test("a press there is heard by its word until the page stops listening", async () => {
    const { onBrowserBar } = await load();
    const window = new EventTarget();
    page(window);
    const heard: unknown[] = [];
    const stop = onBrowserBar((done) => heard.push(done));
    const press = (detail: unknown): void => void window.dispatchEvent(new CustomEvent(`intentic-bar-press`, { detail }));
    press({ id: `search` });
    press({ id: 4 });
    press(null);
    stop();
    press({ id: `settings` });
    expect(heard).toEqual([{ id: `search`, is: `press`, under: undefined }]);
});

test("what was written, walked and chosen there is heard as that, and nothing that is none of it", async () => {
    const { onBrowserBar } = await load();
    const window = new EventTarget();
    page(window);
    const heard: unknown[] = [];
    onBrowserBar((done) => heard.push(done));
    const tell = (detail: unknown): void => void window.dispatchEvent(new CustomEvent(`intentic-bar-press`, { detail }));
    tell({ id: `away`, under: { from: 0.8, to: 0.9 } });
    tell({ id: `filter`, said: { is: `text`, text: `rust`, nth: 4 } });
    tell({ id: `filter`, said: { is: `key`, key: `enter`, back: true } });
    tell({ id: `filter`, said: { is: `choice`, choice: `case` } });
    tell({ id: `filter`, said: { is: `text`, text: 4, nth: `4` } });
    tell({ id: `filter`, said: { is: `paste` } });
    expect(heard).toEqual([
        { id: `away`, is: `press`, under: { from: 0.8, to: 0.9 } },
        { id: `filter`, is: `text`, text: `rust`, nth: 4 },
        { id: `filter`, is: `key`, key: `enter`, back: true },
        { id: `filter`, is: `choice`, choice: `case` },
    ]);
});

const CARRIES = { ...DESKTOP_APP, inBrowser: true, pageBar: true, pageControls: true };

test("only an app whose bar has a middle is given what a page would have in its header", async () => {
    const { browserHasControls, askBrowserBarKeys } = await load();
    const asks = (app: object) => {
        const links = page({ __INTENTIC_DESKTOP__: app });
        askBrowserBarKeys(`filter`);
        return [browserHasControls(), links()];
    };
    expect(asks(CARRIES)).toEqual([true, [`intentic://window?do=bar-keys&item=filter`]]);
    expect(asks({ ...DESKTOP_APP, inBrowser: true, pageBar: true })).toEqual([false, []]);
    expect(asks({ ...DESKTOP_APP, pageControls: true })).toEqual([false, []]);
});

test("what people named is made to hold what the app takes, and what is written stays as it was written", async () => {
    const { announceBrowserBar } = await load();
    const links = page({ __INTENTIC_DESKTOP__: CARRIES });
    announceBrowserBar([
        {
            id: `filter`,
            label: `a\nb`,
            centre: true,
            field: { text: `  two  `, heard: 1, tally: ``, hint: `x`.repeat(80) },
        },
        { id: `whose`, label: `gnp.\u202eexe`, choices: Array.from({ length: 60 }, (_, at) => ({ id: `owner-${at}`, label: `O` })) },
    ]);
    const [filter, whose] = JSON.parse(new URL(links()[0] ?? ``).searchParams.get(`items`) ?? `[]`);
    expect(filter).toEqual({ id: `filter`, label: `a b`, centre: true, field: { text: `  two  `, heard: 1, hint: `${`x`.repeat(59)}…` } });
    expect([whose.label, whose.choices.length]).toEqual([`gnp. exe`, 40]);
});

test("a page that says it at every letter is heard at the last, and what else it said in between is not lost", async () => {
    const { announceBrowserBar, askBrowserBarKeys } = await load();
    const links = page({ __INTENTIC_DESKTOP__: CARRIES });
    const say = (text: string) => announceBrowserBar([{ id: `filter`, label: `Filter`, centre: true, field: { text, heard: text.length } }]);
    say(`r`);
    say(`ru`);
    askBrowserBarKeys(`filter`);
    say(`rus`);
    const told = links().map((link) => new URL(link).searchParams);
    expect(told.map((said) => said.get(`do`))).toEqual([`bar`, `bar`, `bar-keys`]);
    expect(JSON.parse(told[1]?.get(`items`) ?? `[]`)[0].field.text).toBe(`rus`);
});

test("a sign-in ends on a new tab only in a tab of an app that takes the page's word for it", async () => {
    const { endsOnNewTab, endSignIn } = await load();
    const ends = (app: object | undefined): boolean => {
        page({ __INTENTIC_DESKTOP__: app });
        return endsOnNewTab();
    };
    expect([undefined, DESKTOP_APP, { ...DESKTOP_APP, inBrowser: true }, { ...DESKTOP_APP, signInEnds: true }].map(ends)).toEqual([
        false,
        false,
        false,
        false,
    ]);
    const links = page({ __INTENTIC_DESKTOP__: { ...DESKTOP_APP, inBrowser: true, signInEnds: true } });
    expect(endsOnNewTab()).toBe(true);
    endSignIn();
    expect(links()).toEqual([`intentic://window?do=signed-in`]);
});
