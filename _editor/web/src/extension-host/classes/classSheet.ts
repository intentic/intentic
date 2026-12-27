// A STYLESHEET OF UTILITIES CUT DOWN TO THE CLASSES SOMEBODY USES, by its text and in its own order, and what an
// extension's bundle uses of the classes it was promised (extension-surface.css). No browser here: extensionClasses.ts
// holds what is done with it.

interface Block {
    /** A selector list, or an at-rule with its conditions. */
    readonly prelude: string;
    /** What stands between its braces; undefined for a statement (`@layer a, b;`). */
    readonly body: string | undefined;
}

const COMMENT = /\/\*[\s\S]*?\*\//g;
// What can hold a brace or a semicolon that is not one: an escape in a selector, a string, an address.
const OPAQUE = /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\([^"')]*\)|[{};]/g;

const blocksIn = (css: string): Block[] => {
    const found: Block[] = [];
    let from = 0;
    let depth = 0;
    let prelude = ``;
    for (const { 0: mark, index } of css.matchAll(OPAQUE)) {
        if (mark === `{`) {
            if (depth === 0) {
                prelude = css.slice(from, index).trim();
                from = index + 1;
            }
            depth += 1;
        } else if (mark === `}`) {
            depth -= 1;
            if (depth === 0) {
                found.push({ prelude, body: css.slice(from, index) });
                from = index + 1;
            }
        } else if (mark === `;` && depth === 0) {
            found.push({ prelude: css.slice(from, index).trim(), body: undefined });
            from = index + 1;
        }
    }
    return found;
};

// `.hover\:p-0\.5`, and `.\32 xl\:p-4` for a name that starts with a digit.
const CLASS = /\.(-?(?:[a-z_]|\\(?:[0-9a-f]{1,6}\s?|[^0-9a-f]))(?:[\w-]|\\(?:[0-9a-f]{1,6}\s?|[^0-9a-f]))*)/gi;
const ESCAPED = /\\(?:([0-9a-f]{1,6})\s?|([^0-9a-f]))/gi;

// What `group-hover:` and `peer-checked:` look for around an element. It names the place and not the rule: with it counted,
// one `group` in a bundle was a yes to every state of every group there is.
const MARKER = /^(?:group|peer)(?:\/|$)/;

/** The classes a selector list is a rule for. */
export const classesIn = (selector: string): string[] =>
    [...selector.matchAll(CLASS)]
        .map(([, name = ``]) =>
            name.replaceAll(ESCAPED, (_whole, code: string | undefined, char: string | undefined) =>
                code === undefined ? (char ?? ``) : String.fromCodePoint(Number.parseInt(code, 16)),
            ),
        )
        .filter((name) => !MARKER.test(name));

const layersIn = (blocks: readonly Block[]): string[] =>
    blocks.flatMap(({ prelude, body }) => (prelude === `@layer utilities` && body !== undefined ? [body] : []));

// At-rules whose body is more rules. A style rule's own body is left whole: Tailwind nests a rule's states inside it.
const GROUPS = /^@(?:media|supports|container|layer|starting-style)\b/;

const namesIn = (css: string): string[] =>
    blocksIn(css).flatMap(({ prelude, body = `` }) => (GROUPS.test(prelude) ? namesIn(body) : classesIn(prelude)));

/** Every class the utilities layers of `css` have a rule for. */
export const utilityNames = (css: string): ReadonlySet<string> => new Set(layersIn(blocksIn(css.replaceAll(COMMENT, ``))).flatMap(namesIn));

const rulesFor = (css: string, wanted: ReadonlySet<string>): string =>
    blocksIn(css)
        .map(({ prelude, body = `` }) => {
            if (GROUPS.test(prelude)) {
                const rules = rulesFor(body, wanted);
                return rules === `` ? `` : `${prelude}{${rules}}`;
            }
            const names = classesIn(prelude);
            return names.length === 0 || names.some((name) => wanted.has(name)) ? `${prelude}{${body}}` : ``;
        })
        .join(``);

/**
 * `css`'s utilities layers holding only the rules of `wanted`, in the order they stand, with what those rules need beside
 * them: the custom properties they compose with (`@property --tw-…`), and Tailwind's own answer for a browser without that.
 */
export const utilitiesFor = (css: string, wanted: ReadonlySet<string>): string => {
    const blocks = blocksIn(css.replaceAll(COMMENT, ``));
    const layers = layersIn(blocks)
        .map((body) => `@layer utilities{${rulesFor(body, wanted)}}`)
        .join(``);
    const beside = blocks.filter(
        ({ prelude, body }) =>
            body !== undefined &&
            (prelude === `@layer properties` || (prelude.startsWith(`@property `) && layers.includes(prelude.slice(`@property `.length)))),
    );
    return `${beside.map(({ prelude, body }) => `${prelude}{${body}}`).join(``)}${layers}`;
};

// What a string in a bundle is cut at: quotes and the code around them, and a line break written as `\n`.
const BETWEEN = /(?:\\[nrt]|[\s"'`=<>{}();\\])+/;
// A name finished by a value: `text-${tone}/20`, `${tone}-tint`, `"text-" + tone`, `tone + "-tint"`.
const FILLED = [/([\w:/.@-]*)\$\{(?:[^{}`]|`[^`]*`)*\}([\w:/.%-]*)/g, /([\w:/.@-]*\w[-:/])["'`]\s*\+()/g, /()\+\s*["'`]([-:/]\w[\w:/.%-]*)/g];
const JOINT = /\w[-:/]$/;
const JOINED = /^[-:/]\w/;

/**
 * Which of the `promised` classes a bundle's source names. Erring toward more: a word that only happens to be a class
 * costs the one rule it has, and a class that is missed costs the extension its look with nothing said. So a name put
 * together from a value takes every class it could come to.
 */
export const classesUsed = (source: string, promised: ReadonlySet<string>): ReadonlySet<string> => {
    const used = new Set<string>();
    for (const word of new Set(source.split(BETWEEN))) {
        // Whole, or by its parts: an object's keys stand against each other, `{hidden:!open,flex:open}`.
        for (const name of promised.has(word) ? [word] : word.split(/[^\w-]+/)) {
            if (promised.has(name)) {
                used.add(name);
            }
        }
    }
    // What stands before the value and after it, once each however often the bundle says them.
    const shapes = new Map<string, readonly [start: string, end: string]>();
    for (const [, start = ``, end = ``] of FILLED.flatMap((pattern) => [...source.matchAll(pattern)])) {
        if (JOINT.test(start) || promised.has(start) || (start === `` && JOINED.test(end))) {
            shapes.set(`${start} ${end}`, [start, end]);
        }
    }
    for (const [start, end] of shapes.values()) {
        for (const name of promised) {
            if (name.startsWith(start) && name.endsWith(end)) {
                used.add(name);
            }
        }
    }
    return used;
};
