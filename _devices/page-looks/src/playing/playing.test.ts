import "@intentic/testing/dom";
import { artOf, CAN, CANNOT, DO, Playing, PLAYS, type Plays } from "./playing.js";

// The test's page plays nothing: a player here is what it says of itself.
interface Faked {
    paused: boolean;
    duration: number;
    currentTime: number;
    readyState: number;
}
const player = (of: Partial<Faked> = {}): HTMLAudioElement => {
    const made = document.createElement(`audio`);
    const state: Faked = { paused: false, duration: 180, currentTime: 0, readyState: 4, ...of };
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

it(`takes the smallest picture that is large enough, and never one only the page can read`, () => {
    const at = (size: number): MediaImage => ({ src: `https://a.test/${size}`, sizes: `${size}x${size}` });
    expect(artOf([at(544), at(60), at(226)])).toBe(`https://a.test/226`);
    expect(artOf([at(60), at(120)])).toBe(`https://a.test/120`);
    expect(artOf([{ src: `blob:https://a.test/1` }])).toBeUndefined();
    expect(artOf([])).toBeUndefined();
});
