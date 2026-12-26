import type { LocalBrowserTab } from "../../app/environments/localHost";
import { faceOf } from "./paneFace";

const tab = (more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id: 1,
    url: `https://a.test/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});
const face = (more: Partial<LocalBrowserTab>, { library = false, isPrivate = false } = {}) => faceOf(tab(more), { library, isPrivate });

it(`draws nothing where a page or a program's window is, and what stands in for a page where there is none`, () => {
    expect([face({}), face({ program: `computer`, url: `intentic-window:7` })]).toEqual([undefined, undefined]);
    expect([face({ url: `` }), face({ url: `` }, { isPrivate: true })]).toEqual([`newTab`, `private`]);
    expect([face({ crashed: true }), face({ trouble: `locked` }), face({ reading: { at: 0, here: true } })]).toEqual([
        `crashed`,
        `trouble`,
        `reading`,
    ]);
    expect(face({ crashed: true }, { library: true })).toBe(`library`);
});
