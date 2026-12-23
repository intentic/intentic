import type { Lch } from "./colour.js";
import type { Role } from "./curves.js";
import { type Recolour, staysLight } from "./values.js";

// WHAT A RULE'S DECLARATIONS BECOME. Each property says what its colour is for; the few that do not (a border drawn as an
// arrow, text on a button that stays light) are told by what stands beside them in the same rule.

/** As much of a `CSSStyleDeclaration` as is read here. */
export interface Style {
    readonly length: number;
    readonly [index: number]: string;
    getPropertyValue(property: string): string;
    getPropertyPriority(property: string): string;
    setProperty(property: string, value: string, priority?: string): void;
    removeProperty(property: string): string;
}

export interface Change {
    readonly property: string;
    readonly value: string;
    readonly priority: string;
}

const SIDES = [`border-top-color`, `border-right-color`, `border-bottom-color`, `border-left-color`] as const;

const ROLES: ReadonlyMap<string, Role> = new Map([
    [`background-color`, `surface`],
    [`background-image`, `surface`],
    [`border-image-source`, `surface`],
    [`stop-color`, `mark`],
    [`flood-color`, `mark`],
    [`color`, `ink`],
    [`caret-color`, `ink`],
    [`fill`, `mark`],
    [`stroke`, `mark`],
    [`text-decoration-color`, `ink`],
    [`text-emphasis-color`, `ink`],
    [`-webkit-text-fill-color`, `ink`],
    [`-webkit-text-stroke-color`, `ink`],
    ...SIDES.map((side) => [side, `line`] as const),
    [`border-block-start-color`, `line`],
    [`border-block-end-color`, `line`],
    [`border-inline-start-color`, `line`],
    [`border-inline-end-color`, `line`],
    [`outline-color`, `line`],
    [`column-rule-color`, `line`],
    [`scrollbar-color`, `line`],
    [`box-shadow`, `shadow`],
    [`text-shadow`, `shadow`],
    [`filter`, `shadow`],
    [`backdrop-filter`, `shadow`],
] satisfies readonly (readonly [string, Role])[]);

// A shorthand with a variable in it says nothing of its parts until the page is laid out: it is read whole.
const SHORTHANDS: readonly (readonly [shorthand: string, part: string, role: Role])[] = [
    [`background`, `background-color`, `surface`],
    [`border`, `border-top-color`, `line`],
    [`border-color`, `border-top-color`, `line`],
    [`border-top`, `border-top-color`, `line`],
    [`border-right`, `border-right-color`, `line`],
    [`border-bottom`, `border-bottom-color`, `line`],
    [`border-left`, `border-left-color`, `line`],
    [`border-block`, `border-block-start-color`, `line`],
    [`border-block-color`, `border-block-start-color`, `line`],
    [`border-block-start`, `border-block-start-color`, `line`],
    [`border-block-end`, `border-block-end-color`, `line`],
    [`border-inline`, `border-inline-start-color`, `line`],
    [`border-inline-color`, `border-inline-start-color`, `line`],
    [`border-inline-start`, `border-inline-start-color`, `line`],
    [`border-inline-end`, `border-inline-end-color`, `line`],
    [`outline`, `outline-color`, `line`],
    [`column-rule`, `column-rule-color`, `line`],
    [`text-decoration`, `text-decoration-color`, `ink`],
    [`-webkit-text-stroke`, `-webkit-text-stroke-color`, `ink`],
];

/** Properties worth reading at all, before anything is asked of them: most of a stylesheet is not about colour. */
const coloured = (property: string): boolean => ROLES.has(property) || property.startsWith(`--`);

const clear = (value: string): boolean => value === `` || value === `transparent` || /^rgba\([^)]*,\s*0\)$/.test(value);

/** The arrow of a bubble is a border with its neighbours cut away: what it is made of is the bubble. */
const isArrow = (style: Style): boolean => {
    const sides = SIDES.map((side) => style.getPropertyValue(side));
    return sides.some((side) => side === `transparent` || /^rgba\([^)]*,\s*0\)$/.test(side)) && sides.some((side) => !clear(side));
};

/** What a border is for where it is no edge: a chevron is two sides of a box, turned. */
const lineRole = (style: Style): Role => {
    if (isArrow(style)) {
        return `surface`;
    }
    return /rotate|matrix/.test(style.getPropertyValue(`transform`) + style.getPropertyValue(`rotate`)) || style.getPropertyValue(`rotate`) !== ``
        ? `ink`
        : `line`;
};

/** Light words are on something dark, and a light edge around them is too. */
const LIGHT = 0.85;
const WHITE = 0.97;

/** White on one side or two is drawn on something dark, for on a white page it would be nothing; around all four it is a
 *  gap, and stays the colour of what is around it. */
const isStroke = (style: Style, recolour: Recolour): boolean => {
    const sides = SIDES.map((side) => style.getPropertyValue(side)).filter((side) => side !== ``);
    return sides.length > 0 && sides.length < 3 && sides.every((side) => (recolour.read(side)?.l ?? 0) > WHITE);
};

const MASKS: ReadonlySet<string> = new Set([`mask-image`, `-webkit-mask-image`]);

const cutsOut = (style: Style, property: string): boolean => MASKS.has(property) && style.getPropertyValue(property) !== `none`;

/** An icon cut out of its element's background by a picture: that background is what is drawn with. */
const isMasked = (style: Style): boolean => {
    for (let at = 0; at < style.length; at += 1) {
        if (cutsOut(style, style[at] ?? ``)) {
            return true;
        }
    }
    return false;
};

const isGround = (property: string): boolean => property === `background-color` || property === `background-image`;

const drawnBy = (style: Style, property: string): Read[`draws`] => {
    if (cutsOut(style, property)) {
        return `mask`;
    }
    return isGround(property) && style.getPropertyValue(property).includes(`url(`) ? `picture` : undefined;
};

/** What each colour of `style` is for. What its other declarations have to say to that is asked of them once. */
const rolesIn = (style: Style): ((property: string) => Role) => {
    let border: Role | undefined;
    let ground: Role | undefined;
    return (property) => {
        const role = ROLES.get(property) ?? `surface`;
        if (role === `line` && property.startsWith(`border-`)) {
            border ??= lineRole(style);
            return border;
        }
        if (isGround(property)) {
            ground ??= isMasked(style) ? `ink` : `surface`;
            return ground;
        }
        return role;
    };
};

/** What a rule's ground was, kept in the rule beside what it is. It wins and loses where the rule does, so an element can
 *  always say what it was given: pointed at, pressed, in a theme of the page's. */
export const WAS = `--intentic-from`;

export const wasOf = (style: Style): Change | undefined => {
    const property = [`background-color`, `background`].find((one) => style.getPropertyValue(one) !== ``);
    return property === undefined
        ? undefined
        : { property: WAS, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) };
};

export interface Read {
    readonly changes: readonly Change[];
    readonly variables: readonly Change[];
    /** It has a shorthand the engine does not say (`Whole`). */
    readonly unsaid: boolean;
    /** What it draws with a picture: cut out of the background, or laid on it. */
    readonly draws: `mask` | `picture` | undefined;
}

const surfaceOf = (style: Style, recolour: Recolour): Lch | undefined => {
    const plain = style.getPropertyValue(`background-color`);
    return plain === `` ? undefined : recolour.read(plain);
};

/** The shorthands of `style` whose parts are not known yet, as they are in the dark; undefined where it says none. */
const readShorthands = (style: Style, recolour: Recolour): readonly Change[] | undefined => {
    const said = SHORTHANDS.filter(([shorthand, part]) => style.getPropertyValue(part) === `` && style.getPropertyValue(shorthand) !== ``);
    const changes = said.flatMap(([shorthand, , role]) => {
        const value = style.getPropertyValue(shorthand);
        const changed = recolour.value(value, shorthand === `background` && isMasked(style) ? `ink` : role);
        return changed === value ? [] : [{ property: shorthand, value: changed, priority: style.getPropertyPriority(shorthand) }];
    });
    return said.length === 0 ? undefined : changes;
};

/** The declarations of `style` that are something else in the dark, and the variables it sets. */
export const read = (style: Style, recolour: Recolour): Read => {
    const changes: Change[] = [];
    const variables: Change[] = [];
    const roleOf = rolesIn(style);
    let pending = false;
    let draws: Read[`draws`];
    for (let at = 0; at < style.length; at += 1) {
        const property = style[at] ?? ``;
        draws = draws === `mask` ? draws : (drawnBy(style, property) ?? draws);
        if (!coloured(property)) {
            continue;
        }
        const value = style.getPropertyValue(property);
        const priority = style.getPropertyPriority(property);
        if (property.startsWith(`--`)) {
            variables.push({ property, value, priority });
        } else if (value === ``) {
            pending = true;
        } else {
            const changed = recolour.value(value, roleOf(property));
            if (changed !== value) {
                changes.push({ property, value: changed, priority });
            }
        }
    }
    const whole = pending ? readShorthands(style, recolour) : undefined;
    changes.push(...(whole ?? []));
    return { changes: onDark(style, recolour, onLight(style, recolour, changes)), variables, unsaid: pending && whole === undefined, draws };
};

// A SHORTHAND THE ENGINE WILL NOT SAY. `border: 1px solid var(--line); border-left: 0` reads as nothing at all: not the
// shorthand, for a part of it is given apart, and not its parts, for they are not known yet. Only the sheet's own text says
// it, and is read again with each shorthand of the kind noted beside itself.

const NOTE = `--intentic-was-`;
const VARIED = new RegExp(
    `((?:^|[{};]|\\*/)\\s*)(${SHORTHANDS.map(([shorthand]) => shorthand)
        .toSorted((a, b) => b.length - a.length)
        .join(`|`)})\\s*:\\s*((?:"[^"]*"|'[^']*'|\\((?:[^()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))*\\)|[^;{}"'()])*)`,
    `gi`,
);

/** A stylesheet's text with a note of every shorthand that has a variable in it. */
export const noted = (text: string): string =>
    text.replace(VARIED, (all, before: string, shorthand: string, value: string) =>
        value.includes(`var(`) ? `${before}${NOTE}${shorthand.toLowerCase()}:${value};${shorthand}:${value}` : all,
    );

/** Shorthands as they were and as they are, and the parts given apart, which each would take with it. */
export interface Whole {
    readonly shorthands: readonly (Change & { readonly was: string })[];
    readonly apart: readonly Change[];
}

/** What the shorthands `style` does not say become, by the `notes` of its own text. */
export const readWhole = (style: Style, notes: Style, recolour: Recolour): Whole | undefined => {
    const own = Array.from({ length: style.length }, (_, at) => style[at] ?? ``);
    const shorthands: (Change & { was: string })[] = [];
    const apart: Change[] = [];
    for (let at = 0; at < notes.length; at += 1) {
        const note = notes[at] ?? ``;
        const [shorthand = ``, , role = `surface` as const] = SHORTHANDS.find(([name]) => note === NOTE + name) ?? [];
        // `border-top` and `border-color` are both of the border.
        const family = `${/^(?:border|-?[a-z]+-[a-z]+|[a-z]+)/.exec(shorthand)?.[0] ?? shorthand}-`;
        const parts = shorthand === `` ? [] : own.filter((part) => part.startsWith(family));
        if (!parts.some((part) => style.getPropertyValue(part) === ``)) {
            continue;
        }
        const was = notes.getPropertyValue(note).trim();
        const value = recolour.value(was, role === `surface` && isMasked(style) ? `ink` : role);
        shorthands.push({ property: shorthand, was, value, priority: notes.getPropertyPriority(note) });
        apart.push(
            ...parts
                .map((property) => ({ property, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) }))
                .filter(({ property, value: given }) => given !== `` && !apart.some((one) => one.property === property)),
        );
    }
    return shorthands.some(({ was, value }) => was !== value) ? { shorthands, apart } : undefined;
};

/** Dark text on a surface that stays light in the dark (a yellow button's) stays dark with it. */
const onLight = (style: Style, recolour: Recolour, changes: readonly Change[]): readonly Change[] => {
    const surface = surfaceOf(style, recolour);
    if (surface === undefined || !staysLight(surface)) {
        return changes;
    }
    return changes.flatMap((change) => {
        if (change.property !== `color` && change.property !== `fill`) {
            return [change];
        }
        const ink = recolour.read(style.getPropertyValue(change.property));
        return ink === undefined || ink.l > 0.6 ? [change] : [];
    });
};

/** A light edge in a rule that writes in light is around something dark (a button's outline on a blue bar): it stays. */
const onDark = (style: Style, recolour: Recolour, changes: readonly Change[]): readonly Change[] => {
    const isLight = (property: string): boolean => (recolour.read(style.getPropertyValue(property))?.l ?? 0) > LIGHT;
    return changes.some(({ property }) => ROLES.get(property) === `line` && isLight(property)) && (isLight(`color`) || isStroke(style, recolour))
        ? changes.filter(({ property }) => ROLES.get(property) !== `line` || !isLight(property))
        : changes;
};
