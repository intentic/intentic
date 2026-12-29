import "@intentic/testing/dom";
import { awayOf, besideOf, follow, lend } from "./links.js";

// No press a test makes is one the engine trusts, so this is what a trusted one looks like.
const press = (on: string, given: Partial<MouseEvent> = {}): MouseEvent => {
    const path: EventTarget[] = [];
    for (let one = document.querySelector(on); one !== null; one = one.parentElement) {
        path.push(one);
    }
    // SAFETY: what is read of a press in links.ts, all of it here.
    return {
        isTrusted: true,
        defaultPrevented: false,
        button: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        ...given,
        composedPath: () => path,
    } as MouseEvent;
};
const FAR = `https://other.test/a`;

describe(`a link pressed on a page`, () => {
    beforeEach(() => {
        document.body.innerHTML = `<a id="far" href="${FAR}"><b id="word">there</b></a><a id="near" href="/b">here</a><a id="mail" href="mailto:x@y.test">write</a>`;
    });

    it(`says where the page may be about to go, for another site alone`, () => {
        const pressed = [press(`#word`), press(`#near`), press(`#mail`), press(`#far`, { button: 2 }), press(`#far`, { isTrusted: false })];
        expect(pressed.map(awayOf)).toEqual([FAR, undefined, undefined, undefined, undefined]);
    });

    it(`goes where it is freed to, for another site alone and unless the page has taken it`, () => {
        const to = (on: string, given?: Partial<MouseEvent>): string | undefined => {
            follow(press(on, given), (url) => `${url}?freed`);
            return document.querySelector<HTMLAnchorElement>(`a:has(${on}), a${on}`)?.href;
        };
        expect(to(`#far`, { defaultPrevented: true })).toBe(FAR);
        expect(to(`#word`)).toBe(`${FAR}?freed`);
        expect(to(`#near`)?.endsWith(`/b`)).toBe(true);
    });

    it(`says for a moment what is to be copied of it as its menu is asked for, and then what the page wrote`, async () => {
        const near = document.querySelector(`#near`);
        const says = (): string | null | undefined => near?.getAttribute(`href`);
        lend(press(`#near`, { button: 2 }), (url) => `${url}?clean`);
        expect(says()?.endsWith(`/b?clean`)).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(says()).toBe(`/b`);
        // The page has a menu of its own there, or there is nothing to clean.
        lend(press(`#near`, { button: 2, defaultPrevented: true }), (url) => `${url}?clean`);
        lend(press(`#near`, { button: 2 }), (url) => url);
        expect(says()).toBe(`/b`);
    });

    it(`opens beside the page with the middle button or Ctrl, in front with Shift`, () => {
        expect(besideOf(press(`#word`, { button: 1 }))).toEqual({ url: FAR, front: false });
        expect(besideOf(press(`#far`, { ctrlKey: true, shiftKey: true }))).toEqual({ url: FAR, front: true });
    });

    it(`leaves alone a plain press, one the page has taken, and what is no page`, () => {
        const pressed = [press(`#far`), press(`#far`, { button: 1, defaultPrevented: true }), press(`#mail`, { ctrlKey: true })];
        expect(pressed.map(besideOf)).toEqual([undefined, undefined, undefined]);
    });
});
