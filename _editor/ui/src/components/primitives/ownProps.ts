// WHAT PRIMEVUE'S OWN PROPS SAY OF A BUTTON THE KIT DRAWS ITSELF (Button.vue): the props it reads off the attributes it is
// given, and the classes PrimeVue's button would have worn for them.

// PrimeVue's own props, under both spellings a template may use: read off a button's attributes, and never written on the
// element.
const KNOWN = new Map<string, string>(
    [
        `label`,
        `icon`,
        `iconPos`,
        `iconClass`,
        `loading`,
        `as`,
        `link`,
        `severity`,
        `raised`,
        `rounded`,
        `text`,
        `outlined`,
        `size`,
        `variant`,
        `plain`,
        `fluid`,
    ].flatMap((name): [string, string][] => [
        [name, name],
        [name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`), name],
    ]),
);
// What only PrimeVue's component draws. Nothing here asks for it; an extension installed from elsewhere may.
const PRIME_ONLY = new Set([
    `badge`,
    `badgeClass`,
    `badge-class`,
    `badgeSeverity`,
    `badge-severity`,
    `asChild`,
    `as-child`,
    `loadingIcon`,
    `loading-icon`,
    `pt`,
    `ptOptions`,
    `unstyled`,
    `dt`,
]);

/** A boolean attribute as a template writes it: present, however it is spelled, unless it says false. */
export const isOn = (value: unknown): boolean => value === `` || (value !== undefined && value !== null && value !== false);

/** A prop meant to hold words, where it holds any. */
export const wordOf = (value: unknown): string | undefined => (typeof value === `string` && value !== `` ? value : undefined);

type Named = Readonly<Record<string, unknown>>;

/** PrimeVue's props told from what goes on the element; nothing where one of them is only its own component's to draw. */
export const readProps = (attrs: Named): { readonly own: Named; readonly rest: Named } | undefined => {
    const own: Record<string, unknown> = {};
    const rest: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(attrs)) {
        if (PRIME_ONLY.has(name)) {
            return undefined;
        }
        const known = KNOWN.get(name);
        if (known === undefined) {
            rest[name] = value;
        } else {
            own[known] = value;
        }
    }
    return { own, rest };
};

/** The look its own props name, for a button that names none of the kit's. */
export const ownLook = (own: Named): { readonly severity: string | undefined; readonly text: boolean; readonly class: string } => ({
    severity: own[`severity`] as string | undefined,
    text: isOn(own[`text`]) || own[`variant`] === `text`,
    class: ``,
});

/** Which side of the words its glyph stands. */
export const sideOf = (own: Named): string => wordOf(own[`iconPos`]) ?? `left`;

// Props that are a class of the same name, and the two a `variant` may name instead.
const FLAGS = [`link`, `raised`, `rounded`, `outlined`, `plain`, `fluid`];
const VARIANTS = new Set<unknown>([`link`, `outlined`]);
const SIZES = new Map<unknown, string>([
    [`small`, `p-button-sm`],
    [`large`, `p-button-lg`],
]);

/** The classes its own props are, and those of how it stands: its words, its glyph and its wait. */
export const ownClasses = (
    own: Named,
    shown: { readonly label: string | undefined; readonly glyph: boolean; readonly loading: boolean },
): readonly (string | false | undefined)[] => {
    const stacked = [`top`, `bottom`].includes(sideOf(own));
    return [
        SIZES.get(own[`size`]),
        shown.label === undefined ? shown.glyph && `p-button-icon-only` : stacked && `p-button-vertical`,
        shown.loading && `p-button-loading`,
        ...FLAGS.map((name) => (isOn(own[name]) || (VARIANTS.has(name) && own[`variant`] === name)) && `p-button-${name}`),
    ];
};
