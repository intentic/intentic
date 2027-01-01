import "@intentic/testing/dom";
import { h, nextTick, reactive } from "vue";
import Icon from "@intentic/ui/icon";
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
   of 1, and at 125% a turning svg re-painted the whole page every frame. Never SMIL, which does that at any zoom. */
it(`turns a box around the glyph, which carries its name`, () => {
    const host = iconOf({ name: `spinner`, spin: true, "aria-label": `Loading` });
    const box = host.querySelector(`span.ui-icon-turning`);
    expect(named(box)).toEqual({ hidden: null, role: `img`, label: `Loading` });
    expect(box?.querySelector(`svg`)?.getAttribute(`aria-hidden`)).toBe(`true`);
    expect(host.querySelector(`animateTransform, animatetransform`)).toBeNull();
    expect(iconOf({ name: `spinner`, spin: false }).querySelector(`.ui-icon-turning`)).toBeNull();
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
    expect(sectionIcon(`automations`, `check-square`)).toBe(`automations`);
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
