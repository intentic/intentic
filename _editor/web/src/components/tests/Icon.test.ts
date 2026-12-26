import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { h, nextTick, reactive } from "vue";
import Icon from "@intentic/ui/icon";
import { setDeveloperBuild } from "@intentic/ui/motion";
import { mounting } from "../../testing/mounting";
import { iconForEntry } from "../../../../ui/src/icons/fileIcon.js";
import { ICONS, type IconName, isIconName, sectionIcon } from "../../../../ui/src/icons/iconSets.js";

const mount = mounting();

const iconOf = (props: { name: IconName; spin?: boolean; [attribute: string]: unknown }) => mount({ render: () => h(Icon, props) });
const named = (element: Element | null) => ({
    hidden: element?.getAttribute(`aria-hidden`),
    role: element?.getAttribute(`role`),
    label: element?.getAttribute(`aria-label`),
});
const SILENT = { hidden: `true`, role: `img`, label: null };

// Which media questions the page answers yes to; each one asked is remembered.
const answering = (...yes: readonly string[]) => {
    const real = window.matchMedia.bind(window);
    const asked: string[] = [];
    const removed = jest.fn();
    stubGlobal(`matchMedia`, (query: string) => {
        asked.push(query);
        return Object.assign(real(query), yes.some((word) => query.includes(word)) ? { matches: true } : {}, { removeEventListener: removed });
    });
    return { asked, removed };
};

afterEach(() => {
    unstubAllGlobals();
    setDeveloperBuild(true);
});

it(`draws every icon of the vocabulary`, () => {
    const host = mount({ render: () => (Object.keys(ICONS) as IconName[]).map((name) => h(Icon, { name, "data-name": name })) });
    const empty = [...host.querySelectorAll(`svg`)].filter((svg) => svg.querySelector(`path`) === null);
    expect(host.querySelectorAll(`svg`)).toHaveLength(Object.keys(ICONS).length);
    expect(empty).toEqual([]);
});

// Most icons sit beside text that already says the same thing; one given a name is all a screen reader has.
it(`stays out of the accessibility tree until it is named, and follows its name and its drawing`, async () => {
    const props = reactive<{ name: IconName; "aria-label"?: string | undefined }>({ name: `check` });
    const svg = mount({ render: () => h(Icon, props) }).querySelector(`svg`);
    expect(named(svg)).toEqual(SILENT);
    Object.assign(props, { name: `times`, "aria-label": `Failed` });
    await nextTick();
    expect(named(svg)).toEqual({ hidden: null, role: `img`, label: `Failed` });
    expect(svg?.querySelector(`path`)?.getAttribute(`d`)).toBe(ICONS.times.outline);
    props[`aria-label`] = undefined;
    await nextTick();
    expect(named(svg)).toEqual(SILENT);
    expect(iconOf({ name: `clock`, title: `Waiting` }).querySelector(`svg`)?.getAttribute(`aria-hidden`)).toBeNull();
});

/* What turns is an HTML box, never the <svg>: Chromium composites a transform on an SVG element only at an effective zoom
   of 1, and at 125% a turning svg re-painted the whole page every frame. SMIL is kept only in a developer's build. */
it.each([
    [`on a touch screen`, true, [`pointer: coarse`]],
    [`outside a developer's build`, false, []],
])(`turns a box around the glyph, which carries its name, %s`, (_where, developer, yes) => {
    setDeveloperBuild(developer);
    answering(...yes);
    const host = iconOf({ name: `spinner`, spin: true, "aria-label": `Loading` });
    const box = host.querySelector(`span.ui-icon-turning`);
    expect(named(box)).toEqual({ hidden: null, role: `img`, label: `Loading` });
    expect(box?.querySelector(`svg`)?.getAttribute(`aria-hidden`)).toBe(`true`);
    expect(host.querySelector(`animateTransform, animatetransform`)).toBeNull();
    expect(iconOf({ name: `spinner`, spin: false }).querySelector(`.ui-icon-turning`)).toBeNull();
});

// A still icon never asks: a thousand icons on a board would otherwise hold a thousand preference listeners.
it(`slows for reduced motion, asking only while it spins and letting go once it is gone`, () => {
    const { asked, removed } = answering(`reduced-motion`);
    iconOf({ name: `spinner`, spin: false });
    expect(asked.filter((query) => query.includes(`reduced-motion`))).toEqual([]);
    const host = iconOf({ name: `spinner`, spin: true });
    expect(host.querySelector(`animateTransform`)?.getAttribute(`dur`)).toBe(`3s`);
    mount.unmount();
    expect(removed).toHaveBeenCalledWith(`change`, expect.any(Function));
});

it(`takes an extension's icon only where it is one, and a section's own over it`, () => {
    expect([sectionIcon(`terminal`, `code`), sectionIcon(`third-party-view`, `camera`), sectionIcon(`third-party-view`)]).toEqual([
        `terminal`,
        `camera`,
        undefined,
    ]);
    expect([`constructor`, `toString`].filter(isIconName)).toEqual([]);
});

it(`distinguishes destinations from actions even for a saved rail with old icons`, () => {
    expect(sectionIcon(`run`, `play`)).toBe(`apps`);
    expect(sectionIcon(`asks`, `check-square`)).toBe(`asks`);
    expect(sectionIcon(`public`, `send`)).toBe(`share`);
    expect(ICONS.extensions).not.toEqual(ICONS.plug);
});

it(`keeps file operations distinct when they appear in the same menu`, () => {
    const actions = [ICONS.cut, ICONS.copy, ICONS.clone, ICONS.paste, ICONS[`arrows-h`]];
    expect(new Set(actions.map((icon) => JSON.stringify(icon))).size).toBe(actions.length);
    expect(ICONS.sync).not.toEqual(ICONS.refresh);
});

it.each<[string, IconName]>([
    [`notes.ODP`, `presentation`],
    [`figures.pptx`, `presentation`],
    [`jobs.xlsx`, `spreadsheet`],
    [`jobs.tsv`, `spreadsheet`],
    [`jobs.sql`, `database`],
    [`reel.mp4`, `video`],
    [`start.sh`, `terminal`],
    [`docs.zip`, `archive`],
    [`.gitignore`, `git-branch`],
])(`draws the format of %s only when it is a file`, (name, icon) => {
    expect(iconForEntry(name, `file`)).toBe(icon);
    expect(iconForEntry(name, `dir`)).toBe(`folder`);
});
