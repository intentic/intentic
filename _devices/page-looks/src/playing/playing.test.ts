import "@intentic/testing/dom";
import { artOf, CAN, CANNOT, DO, Playing, PLAYS, type Plays } from "./playing.js";

// The test's page plays nothing: a player here is what it says of itself.
interface Faked {
    paused: boolean;
    duration: number;
    currentTime: number;
    readyState: number;
    error: MediaError | null;
}
const player = (of: Partial<Faked> = {}): HTMLAudioElement => {
    const made = document.createElement(`audio`);
    const state: Faked = { paused: false, duration: 180, currentTime: 0, readyState: 4, error: null, ...of };
    for (const name of Object.keys(state) as (keyof Faked)[]) {
        Object.defineProperty(made, name, { configurable: true, get: () => state[name], set: (value: never) => (state[name] = value) });
    }
    made.play = async () => {
        state.paused = false;
        made.dispatchEvent(new Event(`playing`));
    };
    made.pause = () => {
        state.paused = true;
        made.dispatchEvent(new Event(`pause`));
    };
    return made;
};

const named = (metadata: Partial<MediaMetadata> | null): void =>
    void Object.defineProperty(navigator, `mediaSession`, { configurable: true, value: { metadata } });

const heard = () => {
    const said: (Plays | undefined)[] = [];
    const playing = new Playing((plays) => said.push(plays));
    const hands = document.createComment(``);
    playing.handed(hands);
    const plays = (of: HTMLMediaElement): void => void hands.dispatchEvent(new MouseEvent(PLAYS, { relatedTarget: of }));
    return { said, playing, hands, plays };
};
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(() => {
    // Neither is in the test's page.
    Object.assign(globalThis, { MediaStream: class {} });
});
beforeEach(() => named(null));

describe(`what plays in a document`, () => {
    it(`is said with the name and the picture its site gives it, and which of its hands there are`, () => {
        named({ title: ` Song `, artist: `Somebody`, artwork: [{ src: `https://a.test/s.jpg`, sizes: `60x60` }, { src: `https://a.test/m.jpg`, sizes: `226x226` }] });
        const { said, hands, plays } = heard();
        hands.dispatchEvent(new Event(`${CAN}nexttrack`));
        plays(player({ currentTime: 12 }));
        expect(said.at(-1)).toEqual({
            going: true,
            title: `Song`,
            artist: `Somebody`,
            art: `https://a.test/m.jpg`,
            at: 12,
            length: 180,
            rate: 1,
            muted: false,
            can: [`next`, `seek`],
        });
        hands.dispatchEvent(new Event(`${CANNOT}nexttrack`));
        expect(said.at(-1)?.can).toEqual([`seek`]);
    });

    it.each([
        [`a chime`, { duration: 2 }],
        [`one that has not begun`, { paused: true }],
    ])(`is not %s`, (_what, of) => {
        const { said, plays } = heard();
        plays(player(of));
        expect(said).toEqual([]);
    });

    it(`is not what nobody hears, and not a call`, () => {
        const { said, plays } = heard();
        const quiet = player();
        quiet.muted = true;
        plays(quiet);
        const call = player({ duration: Number.POSITIVE_INFINITY });
        Object.defineProperty(call, `srcObject`, { value: new MediaStream() });
        plays(call);
        expect(said).toEqual([]);
    });

    it(`stays once it is muted or stopped, for it can go on, and is the last one begun that is heard`, () => {
        const { said, plays } = heard();
        const [first, second] = [player(), player({ duration: 60 })];
        plays(first);
        first.muted = true;
        first.dispatchEvent(new Event(`volumechange`));
        expect(said.at(-1)).toMatchObject({ going: true, muted: true, length: 180 });
        first.pause();
        expect(said.at(-1)).toMatchObject({ going: false, length: 180 });
        plays(second);
        expect(said.at(-1)).toMatchObject({ going: true, length: 60 });
    });

    it(`is asked of its site where that has a hand for it, and of the player itself where not, or where the site did nothing`, async () => {
        const { said, playing, hands, plays } = heard();
        const asked: string[] = [];
        for (const action of [`nexttrack`, `pause`, `seekto`]) {
            hands.addEventListener(`${DO}${action}`, () => asked.push(`${action} ${hands.data}`));
        }
        const one = player();
        plays(one);
        playing.does({ do: `next` });
        playing.does({ do: `seek`, to: 500 });
        expect([asked, one.currentTime]).toEqual([[], 180]);

        for (const action of [`nexttrack`, `pause`, `seekto`]) {
            hands.dispatchEvent(new Event(`${CAN}${action}`));
        }
        playing.does({ do: `next` });
        playing.does({ do: `seek`, to: 30 });
        playing.does({ do: `pause` });
        expect(asked).toEqual([`nexttrack {}`, `seekto {"seekTime":30}`, `pause {}`]);
        expect(one.paused).toBe(false);
        await later(450);
        expect(one.paused).toBe(true);
        expect(said.at(-1)?.going).toBe(false);
    });
});

describe(`one that stops in the middle`, () => {
    // What a site does as it gives a track up: the player is emptied, and nothing comes after.
    const givesUp = (of: HTMLAudioElement, more: Partial<Faked> = {}): void => {
        Object.assign(of, { paused: true, readyState: 0, currentTime: 0, duration: Number.NaN, ...more });
        of.dispatchEvent(new Event(`emptied`));
    };
    const begun = (of: Partial<Faked> = {}) => {
        named({ title: `Song`, artwork: [{ src: `https://a.test/s.jpg` }] });
        const at = heard();
        at.playing.listen();
        at.hands.dispatchEvent(new Event(`${CAN}nexttrack`));
        const one = player({ currentTime: 46, ...of });
        at.plays(one);
        return { ...at, one };
    };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it(`stays, under its name and where it was, though its site took both back`, () => {
        const { said, one } = begun();
        named(null);
        givesUp(one);
        jest.advanceTimersByTime(3000);
        expect(said.at(-1)).toEqual({
            going: false,
            broke: true,
            title: `Song`,
            artist: undefined,
            art: `https://a.test/s.jpg`,
            at: 46,
            length: 180,
            rate: 1,
            muted: false,
            can: [`next`],
        });
    });

    it(`is said of one the connection stopped, which its player still takes for going`, () => {
        const { said, one } = begun();
        // SAFETY: what is asked of it is only whether there is one.
        Object.assign(one, { error: {} as MediaError });
        one.dispatchEvent(new Event(`error`));
        expect(said.at(-1)?.going).toBe(false);
        jest.advanceTimersByTime(3000);
        expect(said.at(-1)).toMatchObject({ going: false, broke: true, at: 46 });
    });

    it.each([
        [`somebody pressed something on the page just before`, {}, (): void => void dispatchEvent(new Event(`pointerdown`))],
        [`it was at its end`, { currentTime: 178 }, (): void => undefined],
    ])(`is over like any other where %s`, (_what, of, first) => {
        const { said, one } = begun(of);
        first();
        givesUp(one);
        jest.advanceTimersByTime(3000);
        expect(said.at(-1)).toBeUndefined();
    });

    it(`is over where it was stopped long before its site let go of it`, () => {
        const { said, one } = begun();
        one.pause();
        jest.advanceTimersByTime(3000);
        givesUp(one);
        jest.advanceTimersByTime(3000);
        expect(said.at(-1)).toBeUndefined();
    });

    it(`gives way to the next one, and to whoever comes to the page`, async () => {
        const { said, one } = begun();
        givesUp(one);
        jest.advanceTimersByTime(3000);
        Object.assign(one, { readyState: 4, duration: 200 });
        await one.play();
        expect(said.at(-1)).toMatchObject({ going: true, length: 200 });
        expect(said.at(-1)?.broke).toBeUndefined();
        jest.advanceTimersByTime(1000);
        givesUp(one);
        jest.advanceTimersByTime(3000);
        expect(said.at(-1)?.broke).toBe(true);
        dispatchEvent(new Event(`pointerdown`));
        expect(said.at(-1)).toBeUndefined();
    });
});

it(`takes the smallest picture that is large enough, and never one only the page can read`, () => {
    const at = (size: number): MediaImage => ({ src: `https://a.test/${size}`, sizes: `${size}x${size}` });
    expect(artOf([at(544), at(60), at(226)])).toBe(`https://a.test/226`);
    expect(artOf([at(60), at(120)])).toBe(`https://a.test/120`);
    expect(artOf([{ src: `blob:https://a.test/1` }])).toBeUndefined();
    expect(artOf([])).toBeUndefined();
});
