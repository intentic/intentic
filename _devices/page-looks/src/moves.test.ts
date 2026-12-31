import "@intentic/testing/dom";
import { leadsOn, Moves } from "./moves.js";

const HERE = `https://music.test/explore`;
// No press a test makes is one the engine trusts, so this is what a trusted one looks like.
const press = (on: string, given: Partial<MouseEvent> = {}): MouseEvent => {
    const path: EventTarget[] = [];
    for (let one = document.querySelector(on); one !== null; one = one.parentElement) {
        path.push(one);
    }
    // SAFETY: what is read of a press in moves.ts, all of it here.
    return {
        isTrusted: true,
        defaultPrevented: true,
        button: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        timeStamp: 1000,
        ...given,
        composedPath: () => path,
    } as MouseEvent;
};
const leads = (html: string, given?: Partial<MouseEvent>): number | undefined => {
    document.body.innerHTML = html;
    return leadsOn(press(`i`, given), HERE);
};

describe(`a press that leads on in the page`, () => {
    it(`is one on a link to somewhere, this very address included, or on what calls itself a link`, () => {
        expect(leads(`<a href="https://music.test/"><i></i></a>`)).toBe(10_000);
        expect(leads(`<a href="${HERE}"><span role="img"><i></i></span></a>`)).toBe(10_000);
        expect(leads(`<div role="link"><i></i></div>`)).toBe(3000);
    });

    it(`is none that stays, opens something here or beside, or is a button's inside the link`, () => {
        const others = [
            `<i></i>`,
            `<a><i></i></a>`,
            `<a href="${HERE}#songs"><i></i></a>`,
            `<a href="${HERE}#"><i></i></a>`,
            `<a href="mailto:x@y.test"><i></i></a>`,
            `<a href="https://music.test/" target="_blank"><i></i></a>`,
            `<a href="https://music.test/a.mp3" download><i></i></a>`,
            `<a href="https://music.test/" aria-haspopup="menu"><i></i></a>`,
            `<a href="https://music.test/" role="button"><i></i></a>`,
            `<a href="https://music.test/"><button><i></i></button></a>`,
        ];
        expect(others.map((html) => leads(html))).toEqual(others.map(() => undefined));
        const away = [{ button: 1 }, { ctrlKey: true }, { shiftKey: true }, { isTrusted: false }];
        expect(away.map((given) => leads(`<a href="https://music.test/"><i></i></a>`, given))).toEqual(away.map(() => undefined));
    });
});

/** The engine's own ear, by hand. */
class Observer {
    static supportedEntryTypes: readonly string[] = [`soft-navigation`, `interaction-contentful-paint`];
    static readonly heard = new Set<Observer>();
    readonly #tell: PerformanceObserverCallback;
    constructor(tell: PerformanceObserverCallback) {
        this.#tell = tell;
    }
    observe(): void {
        Observer.heard.add(this);
    }
    disconnect(): void {
        Observer.heard.delete(this);
    }
    static paints(startTime: number): void {
        for (const one of Observer.heard) {
            // SAFETY: all that is read of a list of entries in moves.ts.
            one.#tell({ getEntries: () => [{ startTime }] } as unknown as PerformanceObserverEntryList, one as unknown as PerformanceObserver);
        }
    }
}

describe(`what the app is told of it`, () => {
    const plain = globalThis.PerformanceObserver;
    const listeners = new Map<string, (event: unknown) => void>();
    const { addEventListener: listens } = globalThis;
    let said: boolean[] = [];
    const begin = (): void => {
        said = [];
        new Moves((on) => said.push(on)).listen();
    };
    const click = (given: Partial<MouseEvent> = {}): void => {
        document.body.innerHTML = `<a href="https://music.test/"><i></i></a>`;
        listeners.get(`pointerdown`)?.({ timeStamp: 950 });
        listeners.get(`click`)?.(press(`i`, given));
    };
    beforeEach(() => {
        jest.useFakeTimers();
        Observer.supportedEntryTypes = [`soft-navigation`, `interaction-contentful-paint`];
        Object.assign(globalThis, {
            PerformanceObserver: Observer,
            addEventListener: (name: string, hears: (event: unknown) => void) => listeners.set(name, hears),
        });
    });
    afterEach(() => {
        jest.useRealTimers();
        listeners.clear();
        Observer.heard.clear();
        Object.assign(globalThis, { PerformanceObserver: plain, addEventListener: listens });
    });

    it(`is that it is on its way, until what came of that very press is painted`, () => {
        begin();
        click();
        jest.advanceTimersByTime(200);
        expect(said).toEqual([true]);
        // What an earlier press still had to come.
        Observer.paints(700);
        expect(said).toEqual([true]);
        Observer.paints(952);
        expect(said).toEqual([true, false]);
        expect(Observer.heard.size).toBe(0);
        jest.advanceTimersByTime(20_000);
        expect(said).toEqual([true, false]);
    });

    it(`is nothing where that is there at once, or the engine follows the link itself`, () => {
        begin();
        click();
        jest.advanceTimersByTime(40);
        Observer.paints(1000);
        click({ defaultPrevented: false });
        jest.advanceTimersByTime(20_000);
        expect(said).toEqual([]);
    });

    it(`is over with what never came, with the page, and with the next press`, () => {
        begin();
        click();
        jest.advanceTimersByTime(20_000);
        expect(said).toEqual([true, false]);
        click();
        jest.advanceTimersByTime(200);
        listeners.get(`pagehide`)?.({});
        expect(said).toEqual([true, false, true, false]);
        click();
        jest.advanceTimersByTime(200);
        click();
        jest.advanceTimersByTime(200);
        expect(said).toEqual([true, false, true, false, true, false, true]);
    });

    it(`is nothing at all by an engine that would not say it is there`, () => {
        Observer.supportedEntryTypes = [`paint`];
        begin();
        expect(listeners.size).toBe(0);
    });
});
