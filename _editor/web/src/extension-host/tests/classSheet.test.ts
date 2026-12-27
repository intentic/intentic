import { tailwindSheet } from "../../testing/tailwindSheet";
import { classesUsed, utilitiesFor, utilityNames } from "../classes/classSheet";

// The sheet an installed extension's classes come from, cut down to what somebody uses, has to be the one Tailwind would
// have written for just those: between two utilities on one element, the later rule wins.
const APP = [
    `hidden`,
    `md:flex`,
    `p-4`,
    `md:p-2`,
    `p-0.5`,
    `w-1/2`,
    `2xl:p-4`,
    `hover:bg-card`,
    `group-hover:text-content`,
    `[&>svg]:size-4`,
    `truncate`,
];
const EXTENSION = [
    `p-7`,
    `-mt-2`,
    `space-y-3`,
    `bg-danger/15`,
    `hover:bg-muted/20`,
    `group-hover:bg-card/30`,
    `@lg:grid-cols-facts`,
    `transition-[height,background-color]`,
];

const SHEET = `@import "./_editor/web/src/extension-host/classes/extensionClasses.css";`;
const WITHOUT_SURFACE = `
@import "./_editor/web/src/styles.css" reference;
@import "tailwindcss/utilities" layer(utilities);
@import "./_editor/ui/src/styles/utilities.css";
`;

// The rules alone, with two groups of one condition that nothing stands between read as the one Tailwind makes of them.
const rulesOf = (css: string): string => {
    const text = css.slice(css.indexOf(`@layer utilities`)).replaceAll(/\s+/g, ` `);
    const joined = text.replaceAll(/(@[^{}]+\{)((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}\1/g, `$1$2`);
    return joined === text ? text : rulesOf(joined);
};

test(`cut down to the classes used, it is what Tailwind writes for those alone, in the same order`, async () => {
    const wanted = new Set([...APP, ...EXTENSION]);
    const promised = await tailwindSheet(SHEET, APP);
    const cut = utilitiesFor(promised, wanted);
    expect(rulesOf(cut)).toBe(rulesOf(utilitiesFor(await tailwindSheet(WITHOUT_SURFACE, [...wanted]), wanted)));
    expect([...wanted].filter((name) => !utilityNames(cut).has(name))).toEqual([]);
    expect(cut.length).toBeLessThan(promised.length / 10);
    // the app's own `md:p-2` still beats an extension's `p-7`.
    expect(cut.indexOf(`.md\\:p-2`)).toBeGreaterThan(cut.indexOf(`.p-7`));
    // and what those rules compose with is there: a `space-y` reads `--tw-space-y-reverse`.
    expect(cut).toContain(`@property --tw-space-y-reverse`);
    expect(cut).not.toContain(`@property --tw-backdrop-blur`);
    // two whole Tailwind builds over the app's sources: seconds on an idle machine, many more on a loaded one.
}, 60_000);

const promised = new Set([
    `flex`,
    `hidden`,
    `p-4`,
    `p-0.5`,
    `rounded`,
    `rounded-lg`,
    `text-danger`,
    `text-danger/20`,
    `text-success`,
    `bg-danger-tint`,
    `hover:flex`,
    `block`,
]);
const used = (source: string): string[] => [...classesUsed(source, promised)].toSorted();

test(`finds the classes a bundle spells out, however its strings and objects are written`, () => {
    expect(used(`o("div",{class:"flex p-4 p-0.5"})`)).toEqual([`flex`, `p-0.5`, `p-4`]);
    expect(used(`{class:s({hidden:!e,flex:e})}`)).toEqual([`flex`, `hidden`]);
    expect(used(`"a\\nflex\\thidden"`)).toEqual([`flex`, `hidden`]);
    expect(used("`rounded-lg ${a?`text-danger`:'hover:flex'}`")).toEqual([`hover:flex`, `rounded-lg`, `text-danger`]);
    expect(used(`"flexible p-40"`)).toEqual([]);
});

test(`takes every class a name finished by a value could come to`, () => {
    expect(used("`text-${tone}`")).toEqual([`text-danger`, `text-danger/20`, `text-success`]);
    expect(used("`text-${tone}/20`")).toEqual([`text-danger/20`]);
    expect(used("`hover:${name}`")).toEqual([`hover:flex`]);
    expect(used("`bg-${tone}-tint`")).toEqual([`bg-danger-tint`]);
    expect(used("`${kind}-danger`")).toEqual([`text-danger`]);
    expect(used("`rounded${big?`-lg`:``}`")).toEqual([`rounded`, `rounded-lg`]);
    expect(used("`rounded${size}`")).toEqual([`rounded`, `rounded-lg`]);
    expect(used(`"text-"+tone`)).toEqual([`text-danger`, `text-danger/20`, `text-success`]);
    expect(used(`kind+"-danger"`)).toEqual([`text-danger`]);
    // an object's key is no start of a name, nor is a value of any kind the whole of one.
    expect(used("{hover:e,text:t};`${a}${b}`")).toEqual([]);
});
