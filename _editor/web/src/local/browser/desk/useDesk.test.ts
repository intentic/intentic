import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, shallowRef } from "vue";
import type { LocalBrowserAct, LocalBrowserListed, LocalBrowserRoom, LocalBrowserRoster, LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import { BROWSING_SOURCE } from "../../../features/browsers/omnibox/browsingSource";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import Desk from "./Desk.vue";
import RoomOver from "./RoomOver.vue";
import { provideDesk } from "./useDesk";

// Intentic OS's desktop, and the same over a page: who has the keyboard, and what a press or a name typed to the assistant opens.

const mount = mounting();
const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve));
const NOTHING_VISITED = provided(BROWSING_SOURCE, {
    history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] }),
    forget: async () => 0,
    suggest: async (q: string) => ({ q, suggestions: [] }),
});

const app = (name: string) => ({ key: `debian:${name.toLowerCase()}`, name, mark: { color: `#5c5543` } });
const OWN: LocalBrowserListed = { id: `own1`, name: `Office PC`, own: true, apps: [app(`Blender`), app(`Steam`)] };
const ROSTER: LocalBrowserRoster = { signedIn: true, sandboxes: [OWN], downloads: `file:///home/me/Downloads/` };
const tab = (id: number, url: string): LocalBrowserTab => ({ id, url, loading: false, back: false, forward: false });
const DESK = tab(1, ``);
const SITE = tab(2, `https://news.test/`);

const shown = async (first: { front: LocalBrowserTab; room?: LocalBrowserRoom }) => {
    const acts: LocalBrowserAct[] = [];
    const went: [url: string, newTab: boolean][] = [];
    const [focused, more]: [number[], number[]] = [[], []];
    const stateOf = (front: LocalBrowserTab, room: LocalBrowserRoom | undefined): LocalBrowserState => ({
        tabs: [front],
        active: front.id,
        laid: [],
        closed: [],
        screen: true,
        ...(room === undefined ? {} : { room }),
    });
    const state = shallowRef(stateOf(first.front, first.room));
    const bar = document.createElement(`div`);
    const address = document.createElement(`input`);
    bar.append(address);
    const held: { desk?: ReturnType<typeof provideDesk> } = {};
    const Browser = defineComponent(() => {
        const desk = provideDesk(
            { focusPage: async () => void focused.push(1), openPasswords: async () => {} },
            () => state.value,
            { act: (asked) => void acts.push(asked), go: (url, newTab) => void went.push([url, newTab]), more: () => void more.push(1), bar: () => bar },
        );
        held.desk = desk;
        return () => [
            state.value.active === DESK.id ? h(Desk, { roster: ROSTER }) : null,
            desk.isOver.value ? h(RoomOver, { roster: ROSTER, onLeave: desk.leave }) : null,
        ];
    });
    const place = mount(Browser, {}, { plugins: [(one) => one.use(PrimeVue, { unstyled: true })], provides: [NOTHING_VISITED] });
    document.body.append(bar);
    const now = async (front: LocalBrowserTab, room?: LocalBrowserRoom): Promise<void> => {
        state.value = stateOf(front, room);
        await settle();
        await nextTick();
    };
    const tile = (name: string): HTMLElement | undefined => [...place.querySelectorAll<HTMLElement>(`[data-desk-thing]`)].find((one) => one.textContent?.includes(name));
    const press = async (name: string): Promise<void> => {
        tile(name)?.querySelector(`button`)?.click();
        await nextTick();
    };
    const key = async (named: string): Promise<void> => {
        document.activeElement?.dispatchEvent(new KeyboardEvent(`keydown`, { key: named, bubbles: true, cancelable: true }));
        await nextTick();
    };
    await nextTick();
    if (held.desk === undefined) {
        throw new Error(`nothing was drawn`);
    }
    return { place, desk: held.desk, acts, went, focused, more, address, now, tile, press, key, stands: () => held.desk?.frame.value };
};
const room = (more: Partial<LocalBrowserRoom> = {}): LocalBrowserRoom => ({ is: `there`, laid: true, ...more });
const KEYS: LocalBrowserAct = { do: `room`, does: `keys` };
const COMES: LocalBrowserAct = { do: `room`, does: `comes` };
const TOOK: LocalBrowserAct = { do: `room`, does: `took` };
const STEAM: LocalBrowserAct = { do: `sandbox`, path: `/s/own1/floating/app?app=debian%3Asteam&name=Steam` };

afterEach(() => jest.restoreAllMocks());

describe(`the desktop`, () => {
    it(`gives the assistant the keyboard once it is on screen, but not from under somebody who writes`, async () => {
        const { address, acts, now } = await shown({ front: DESK, room: room({ laid: false }) });
        jest.spyOn(Document.prototype, `hasFocus`).mockReturnValue(true);
        address.focus();
        await now(DESK, room());
        expect(acts, `an address nobody began`).toEqual([COMES]);
        await now(DESK, room({ laid: false }));
        address.value = `news`;
        await now(DESK, room());
        expect(acts).toEqual([COMES]);
    });

    it(`has the assistant where its middle is, and nowhere once something else is in front`, async () => {
        const { stands, now } = await shown({ front: DESK, room: room() });
        expect([stands()?.over, stands()?.element.dataset[`deskRoom`]]).toEqual([false, `laid`]);
        await now(SITE, room({ laid: false }));
        expect(stands()).toBeUndefined();
    });

    it(`lights up what is typed by name, and opens it from there with what was typed gone`, async () => {
        const { desk, tile, key, acts, now } = await shown({ front: DESK, room: room() });
        expect(tile(`Steam`)?.classList.contains(`lit`)).toBe(false);
        await now(DESK, room({ typed: `ste` }));
        expect(tile(`Steam`)?.classList.contains(`lit`)).toBe(true);
        // Down, as the app says once the assistant's page had no use for it.
        desk.shows.row();
        expect(document.activeElement?.textContent).toContain(`Steam`);
        (document.activeElement as HTMLElement).click();
        expect(acts).toEqual([TOOK, STEAM]);
        // Another than that leaves the words where they are.
        acts.length = 0;
        await key(`ArrowLeft`);
        (document.activeElement as HTMLElement).click();
        expect(acts).toEqual([{ do: `sandbox`, path: `/s/own1/floating/app?app=debian%3Ablender&name=Blender` }]);
    });

    it(`has one that stands nowhere in the row in the place of its last, which is the way to the rest`, async () => {
        const { place, tile, press, more, now } = await shown({ front: DESK, room: room() });
        const count = (): number => place.querySelectorAll(`[data-desk-thing]`).length;
        const before = count();
        await press(`More`);
        expect(more).toHaveLength(1);
        await now(DESK, room({ typed: `passw` }));
        expect([tile(`Passwords`)?.classList.contains(`lit`), tile(`More`), count()]).toEqual([true, undefined, before]);
    });

    it(`has the keyboard go back up from the row`, async () => {
        const { desk, key, acts } = await shown({ front: DESK, room: room() });
        for (const back of [`ArrowUp`, `Escape`]) {
            desk.shows.row();
            await key(back);
        }
        expect(acts).toEqual([KEYS, KEYS]);
    });
});

describe(`the assistant over a page`, () => {
    it(`comes and goes by the same keys, and the page has the keyboard once it is gone`, async () => {
        const { place, desk, stands, focused, now } = await shown({ front: SITE, room: room({ laid: false }) });
        desk.shows.room();
        await nextTick();
        expect([place.querySelector(`[data-room-over]`) !== null, stands()?.over]).toEqual([true, true]);
        await now(SITE, room());
        desk.shows.room();
        await settle();
        expect([place.querySelector(`[data-room-over]`), stands(), focused.length]).toEqual([null, undefined, 0]);
        await now(SITE, room({ laid: false }));
        expect(focused).toHaveLength(1);
    });

    it(`goes by Escape in it, by a press beside it, and with what is opened from it`, async () => {
        const { place, desk, acts, went, press, now } = await shown({ front: SITE, room: room() });
        const isUp = (): boolean => place.querySelector(`[data-room-over]`) !== null;
        const up = async (): Promise<void> => {
            desk.shows.room();
            await nextTick();
            expect(isUp()).toBe(true);
        };
        await up();
        desk.shows.roomAway();
        await nextTick();
        expect(isUp()).toBe(false);
        await up();
        place.querySelector(`[data-over-page]`)?.dispatchEvent(new MouseEvent(`pointerdown`, { bubbles: true }));
        await nextTick();
        expect(isUp()).toBe(false);
        await up();
        await press(`Steam`);
        expect([isUp(), acts.at(-1)]).toEqual([false, STEAM]);
        // The page under it stays what it is.
        await up();
        await press(`Downloads`);
        expect([isUp(), went]).toEqual([false, [[`file:///home/me/Downloads/`, true]]]);
        // And with a tab gone to by its own keys.
        await up();
        await now(tab(3, `https://other.test/`), room());
        expect(isUp()).toBe(false);
    });

    it(`is the desktop's own where that is in front`, async () => {
        const { place, desk, acts } = await shown({ front: DESK, room: room() });
        desk.shows.room();
        await nextTick();
        expect([place.querySelector(`[data-room-over]`), acts]).toEqual([null, [KEYS]]);
    });
});
