import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import type {
    LocalBrowserBeside,
    LocalBrowserHost,
    LocalBrowserRoster,
    LocalBrowserState,
    LocalBrowserTab,
} from "../../../app/environments/localHost";
import { NO_MARKS } from "../../../features/browsers/bookmarks/bookmarkTree";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import type { BrowserCommand } from "../browserCommands";
import OpenPanel from "./OpenPanel.vue";
import type { OpenThing } from "./openThings";

// The list under the +: what is pressed opens in a tab, and its end, or Shift, puts it beside what is in front.

const mount = mounting();

const NOTHING_VISITED = provided(BROWSING_SOURCE, {
    history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] }),
    forget: async () => 0,
    suggest: async (q: string) => ({ q, suggestions: [] }),
});
const GIMP = { key: `debian:gimp`, name: `GIMP`, mark: { color: `#5c5543` }, running: false };
const ROSTER: LocalBrowserRoster = {
    signedIn: true,
    sandboxes: [
        { id: `shop`, name: `Shop`, pinned: true, apps: [GIMP] },
        { id: `docs`, name: `Docs` },
    ],
};
const NEWS: LocalBrowserTab = { id: 3, url: `https://news.test/`, title: `News`, loading: false, back: false, forward: false };

let ran: string[] = [];
const COMMANDS: readonly BrowserCommand[] = [
    { id: `newTab`, name: `New tab`, icon: `plus`, run: () => void ran.push(`newTab`) },
    { id: `history`, name: `History`, icon: `history`, run: () => void ran.push(`history`) },
];

const opened = async (more: { tabs?: readonly LocalBrowserTab[]; roster?: LocalBrowserRoster; width?: number; screen?: boolean } = {}) => {
    const opens: [name: string, beside: LocalBrowserBeside | undefined][] = [];
    const [went, pinned, focused]: [string[], [string, boolean][], number[]] = [[], [], []];
    const aimed = ref<string>();
    const bar = document.createElement(`div`);
    Object.defineProperty(bar, `clientWidth`, { value: more.width ?? 1200 });
    const plus = document.createElement(`button`);
    // Drawn somewhere: a panel does not hang off what is not.
    plus.getBoundingClientRect = () => new DOMRect(400, 0, 32, 32);
    bar.append(plus);
    document.body.append(bar);
    const tabs = more.tabs ?? [NEWS];
    const state: LocalBrowserState = { tabs: [...tabs], active: tabs[0]?.id ?? null, laid: [], closed: [], screen: more.screen === true };
    const host = unstubbed<LocalBrowserHost>(`host`, {
        elsewhere: async () => [],
        focusPage: async () => void focused.push(1),
        openPasswords: async () => void went.push(`passwords`),
    });
    const panel = ref<{ toggle: () => void }>();
    mount(
        OpenPanel,
        {
            ref: panel,
            host,
            state,
            roster: more.roster ?? ROSTER,
            marks: NO_MARKS,
            commands: COMMANDS,
            anchor: plus,
            bar,
            carrier: { over: () => undefined, back: () => undefined, drop: () => undefined },
            onOpen: (thing: OpenThing, beside: LocalBrowserBeside | undefined) => void opens.push([thing.face.label, beside]),
            onGo: (path: string) => void went.push(path),
            onPin: (sandbox: string, on: boolean) => void pinned.push([sandbox, on]),
            onAim: (thing: OpenThing | undefined) => (aimed.value = thing?.face.label),
        },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })], provides: [NOTHING_VISITED] },
    );
    panel.value?.toggle();
    const field = await waitFor(() => {
        const input = document.querySelector<HTMLInputElement>(`[data-opener] input`);
        expect(input !== null && document.activeElement === input).toBe(true);
        return input;
    });
    const row = (name: string): HTMLElement | undefined =>
        [...document.querySelectorAll<HTMLElement>(`[role="option"]`)].find((one) => one.textContent?.includes(name) === true);
    const key = async (named: string, shift = false): Promise<void> => {
        field?.dispatchEvent(new KeyboardEvent(`keydown`, { key: named, shiftKey: shift, bubbles: true, cancelable: true }));
        await nextTick();
    };
    const type = async (text: string): Promise<void> => {
        if (field !== null) {
            field.value = text;
            field.setSelectionRange(text.length, text.length);
            field.dispatchEvent(new InputEvent(`input`, { inputType: `insertText`, bubbles: true }));
        }
        await nextTick();
    };
    const isUp = (): boolean => document.querySelector(`[data-opener]`) !== null;
    return { opens, went, pinned, focused, aimed, row, key, type, isUp };
};
const BESIDE: LocalBrowserBeside = { by: 3, side: `right` };

it(`opens what is pressed in a tab, and beside what is in front by its end or with Shift`, async () => {
    for (const [press, beside] of [
        [(row: HTMLElement | undefined) => row?.click(), undefined],
        [(row: HTMLElement | undefined) => row?.querySelector(`button`)?.click(), BESIDE],
        [(row: HTMLElement | undefined) => row?.dispatchEvent(new MouseEvent(`click`, { shiftKey: true, bubbles: true })), BESIDE],
    ] as const) {
        const { opens, row } = await opened();
        press(row(`Docs`));
        expect(opens).toEqual([[`Docs`, beside]]);
        mount.unmount();
    }
});

it(`opens what is typed and entered in a tab, as a new tab's address bar does, and a name before a search for it`, async () => {
    const { opens, key, type, isUp } = await opened();
    await type(`gi`);
    await key(`Enter`);
    expect(opens).toEqual([[`GIMP`, undefined]]);
    await waitFor(() => expect(isUp()).toBe(false));
});

it(`does what the browser is asked for by name, and gives a sum's answer without going anywhere`, async () => {
    ran = [];
    const { opens, key, type, row, isUp } = await opened();
    await type(`new tab`);
    expect(row(`New tab`)?.textContent).toContain(`New tab`);
    await type(`2*21`);
    expect(row(`42`)?.textContent).toContain(`42`);
    await key(`Enter`);
    expect([opens, isUp()]).toEqual([[], true]);
    await type(`hist`);
    row(`History`)?.click();
    await waitFor(() => expect(isUp()).toBe(false));
    expect([ran, opens]).toEqual([[`history`], []]);
});

it(`goes over the list with the arrows, and puts what they are on beside with Shift and Enter`, async () => {
    const { opens, key } = await opened();
    await key(`ArrowDown`);
    await key(`ArrowRight`);
    await key(`Enter`, true);
    expect(opens).toEqual([[`Shop`, BESIDE]]);
});

it(`shows where it would stand once the pointer rests on an end, and not after`, async () => {
    const { aimed, row } = await opened();
    row(`Docs`)?.dispatchEvent(new Event(`pointermove`, { bubbles: true }));
    const end = row(`Docs`)?.querySelector(`button`);
    end?.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(aimed.value).toBeUndefined();
    await waitFor(() => expect(aimed.value).toBe(`Docs`));
    end?.dispatchEvent(new Event(`pointerleave`));
    await waitFor(() => expect(aimed.value).toBeUndefined());
});

it.each([
    [`in a narrow window`, { width: 500 }],
    [`beside three`, { tabs: [NEWS, { ...NEWS, id: 4 }, { ...NEWS, id: 5 }].map((tab) => ({ ...tab, split: 9 })), width: 3000 }],
    [`on a new tab, which it takes the place of`, { tabs: [{ ...NEWS, url: `` }] }],
])(`has nowhere beside %s, and opens it in a tab whatever is held`, async (_where, given) => {
    const { opens, row } = await opened(given);
    expect(row(`Docs`)?.querySelector(`button`)).toBeNull();
    row(`Docs`)?.dispatchEvent(new MouseEvent(`click`, { shiftKey: true, bubbles: true }));
    expect(opens).toEqual([[`Docs`, undefined]]);
});

it(`offers no second place to a sandbox that is on screen`, async () => {
    const { row } = await opened({ tabs: [{ ...NEWS, drawn: `editor`, sandbox: `docs` }] });
    expect(row(`Docs`)?.querySelector(`button`)).toBeNull();
    expect(row(`Shop`)?.querySelector(`button`)).not.toBeNull();
});

it(`goes at Escape, and the page has the keyboard back`, async () => {
    const { key, isUp, focused } = await opened();
    await key(`Escape`);
    await waitFor(() => expect(isUp()).toBe(false));
    expect(focused).toEqual([1]);
});

it(`is the way to sign in for nobody`, async () => {
    const { went } = await opened({ roster: { signedIn: false, sandboxes: [] } });
    [...document.querySelectorAll(`button`)].find((one) => one.textContent?.includes(`Sign in`))?.click();
    expect(went).toEqual([`/login`]);
});

/* ---- On Intentic OS, whose desktop it is ------------------------------------------------------------------------- */

const OWN = {
    id: `own1`,
    name: `Office PC`,
    own: true,
    here: true,
    apps: [GIMP],
    folders: [{ path: `notes/2026`, pinned: true as const }, { path: `trips/holiday` }],
};
const ON_PC: LocalBrowserRoster = { signedIn: true, downloads: `file:///home/me/Downloads/`, sandboxes: [OWN, ...ROSTER.sandboxes] };
const headings = (): (string | undefined)[] =>
    [...document.querySelectorAll(`[data-opener] [role="group"]`)].map((one) =>
        document.getElementById(one.getAttribute(`aria-labelledby`) ?? ``)?.lastElementChild?.textContent?.trim(),
    );
const button = (words: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>(`[data-opener] button`)].find((one) => one.ariaLabel === words || one.textContent?.trim() === words);

it(`keeps this PC's files, contacts, folders, settings, passwords and apps to get a press away once it has an app`, async () => {
    const { opens, went, row } = await opened({ roster: ON_PC, screen: true });
    expect(headings().slice(0, 2)).toEqual([`Places`, `On this PC`]);
    expect([`Files`, `Downloads`, `Contacts`, `2026`, `GIMP`].map((name) => row(name) !== undefined)).toEqual([true, true, true, true, true]);
    // One nobody goes to is found by typing.
    expect(row(`holiday`)).toBeUndefined();
    // Its desktop has them no more: they are at the foot of this, whatever is above.
    expect(button(`Settings`)?.closest(`footer`)).not.toBeNull();
    row(`2026`)?.click();
    expect([opens, went]).toEqual([[[`2026`, undefined]], []]);
    mount.unmount();
    const again = await opened({ roster: ON_PC, screen: true });
    button(`Get apps`)?.click();
    expect(again.went).toEqual([`/s/own1/ext/run?get=apps`]);
    mount.unmount();
    // And with nobody signed in, who has no apps to get.
    const alone = await opened({ roster: { signedIn: false, sandboxes: [] }, screen: true });
    expect([`Get apps`, `Settings`].map((name) => button(name) !== undefined)).toEqual([false, true]);
    button(`Passwords`)?.click();
    expect(alone.went).toEqual([`passwords`]);
});

it(`has none of that in a browser on any other computer`, async () => {
    await opened();
    expect([`Get apps`, `Passwords`, `Settings`].map((name) => button(name))).toEqual([undefined, undefined, undefined]);
});

it(`finds the contacts by name, and goes to them`, async () => {
    const { opens, key, type } = await opened({ roster: ON_PC });
    await type(`conta`);
    await key(`Enter`);
    expect(opens).toEqual([[`Contacts`, undefined]]);
});

it(`finds any folder of this PC's by name, and goes by itself only to one the person goes to`, async () => {
    const { opens, key, type, row } = await opened({ roster: ON_PC });
    // Enter there is a search for the word, with the folder of that name under it.
    await type(`holiday`);
    expect([row(`holiday`), row(`trips`)].map((one) => one?.getAttribute(`aria-selected`))).toEqual([`true`, `false`]);
    await type(`2026`);
    expect(row(`2026`)?.textContent).toContain(`notes`);
    await key(`Enter`);
    expect(opens).toEqual([[`2026`, undefined]]);
});
