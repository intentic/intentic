// The editor's semantic colour roles, evaluated per look. `data-mode="dark"` is set on <html>, the element `:root`
// matches too, so every look is one element's cascade: the dark block's declarations override the light ones, and a
// `var()` resolves against whichever look is being evaluated, as a browser resolves it there. A skin is one more step
// of that cascade over the dark scheme: its sheet loads after the kit's, and its root blocks (`[data-skin|="sanctum"]`,
// `:root[data-skin|="sanctum"]`, `[data-skin="sanctum-sunset"]`) restate roles and the primary ramp over the dark ones.
// Sunset wears Sanctum's sheet and then its own.
import { argb } from "./colour.mjs";
import { declarations, evaluate } from "./css.mjs";

const ROLE = /^var\(--role-([\w-]+)\)$/;
const DARK = `[data-mode="dark"]`;

// A family selector matches variants too. An exact selector only matches the final skin, even in a shared sheet.
const matchesRoot = (scope, skin) => {
    const match = /^(?::root)?\[data-skin(\|?)="([\w-]+)"\]$/u.exec(scope);
    return match && (skin === match[2] || (match[1] && skin.startsWith(`${match[2]}-`)));
};

/**
 * The custom properties each look sees on the root, as Maps of name to raw value: `light`, and one for every key of
 * `skins`, the dark scheme wearing that key's skins in order (`[{ name, css }]`, none for the plain dark).
 */
export const schemes = (primitiveCss, semanticCss, skins = { dark: [] }) => {
    const all = [...declarations(primitiveCss), ...declarations(semanticCss)];
    const light = new Map(all.filter(({ scope }) => scope !== DARK).map(({ name, value }) => [name, value]));
    const dark = all.filter(({ scope }) => scope === DARK);
    const wearing = (worn) => {
        const variant = worn.at(-1)?.name;
        const skin = worn.flatMap(({ css }) => declarations(css).filter(({ scope }) => matchesRoot(scope, variant)));
        return new Map([...light, ...[...dark, ...skin].map(({ name, value }) => [name, value])]);
    };
    return { light, ...Object.fromEntries(Object.entries(skins).map(([look, worn]) => [look, wearing(worn)])) };
};

/** Each look of {@link schemes} as `[resourceName, "#AARRGGBB"]` pairs in the order the roles are declared. */
export const roleColours = (primitiveCss, semanticCss, skins) => {
    const roles = declarations(semanticCss).filter(({ scope, name, value }) => scope.startsWith(`@theme`) && name === `--color-${value.match(ROLE)?.[1]}`);
    const scheme = (values) =>
        roles.map(({ name, value }) => {
            try {
                return [name.slice(`--color-`.length).replaceAll(`-`, `_`), argb(evaluate(value, (key) => values.get(key)))];
            } catch (error) {
                throw new Error(`${name}: ${error.message}`, { cause: error });
            }
        });
    return Object.fromEntries(Object.entries(schemes(primitiveCss, semanticCss, skins)).map(([look, values]) => [look, scheme(values)]));
};
