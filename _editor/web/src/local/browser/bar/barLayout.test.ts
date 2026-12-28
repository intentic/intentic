// What of a page's stands after the address, by how much room the bar has.
import type { LocalBrowserBarItem } from "../../../app/environments/localHost";
import { fitted, roomAfter, widthOf } from "./barLayout";

const whose: LocalBrowserBarItem = {
    id: `whose`,
    label: `Whose sessions`,
    choices: [
        { id: `c0`, label: `Everyone`, on: true },
        { id: `c1`, label: `Mine` },
    ],
};
const started: LocalBrowserBarItem = { id: `new`, icon: `plus`, label: `New agent`, named: true };
const away: LocalBrowserBarItem = { id: `away`, icon: `moon`, label: `I'm leaving` };
const settings: LocalBrowserBarItem = { id: `settings`, icon: `sliders-h`, label: `Settings` };
const items = [whose, started, away, settings];
const said = (room: number) => {
    const { shown, more } = fitted(items, room);
    return { shown: shown.map(({ item, unfolded }) => `${item.id}${unfolded ? `+` : ``}`), more: more.map(({ id }) => id) };
};

it(`draws everything whole where there is room`, () => {
    expect(said(60)).toEqual({ shown: [`whose+`, `new+`, `away`, `settings`], more: [] });
});

it(`takes names away before things, the last of them first`, () => {
    // What is a glyph alone has no name to lose.
    const whole = [widthOf(whose, true), widthOf(started, true), widthOf(away, false), widthOf(settings, false)].reduce((sum, one) => sum + one, 0);
    expect(said(whole).shown).toEqual([`whose+`, `new+`, `away`, `settings`]);
    expect(said(whole - 0.1).shown).toEqual([`whose+`, `new`, `away`, `settings`]);
    expect(said(12).shown).toEqual([`whose`, `new`, `away`, `settings`]);
});

it(`keeps the words of what stands badly past the names of the rest`, () => {
    const short: LocalBrowserBarItem = { id: `metrics`, icon: `memory`, label: `Memory 13 / 17 GiB`, tone: `warn` };
    const { shown } = fitted([whose, started, short], widthOf(whose, false) + widthOf(started, false) + widthOf(short, true));
    expect(shown.map(({ unfolded }) => unfolded)).toEqual([false, false, true]);
});

it(`lists what does not fit, and loses none of it`, () => {
    for (const room of [11, 9, 6, 2, 0, -20]) {
        const { shown, more } = said(room);
        expect([...shown.map((id) => id.replace(`+`, ``)), ...more]).toEqual(items.map(({ id }) => id));
    }
    expect(said(0)).toEqual({ shown: [], more: [`whose`, `new`, `away`, `settings`] });
});

it(`leaves a site's address more of the bar than a sandbox's, which goes by its name`, () => {
    expect(roomAfter(80, { hasCentre: false, isSite: true })).toBeLessThan(roomAfter(80, { hasCentre: true, isSite: false }));
});
