// What the phone's core reads of the wire, as its two languages declare it (_editor/mobile-core/src/wire/*.{rs,blood}): each
// type by name, with the words a string enum knows, the kinds a tagged union reads and the fields a struct holds, all spelled
// as JSON spells them. And a walk of one of them beside a contract schema, which says what the contract has and it leaves out.

const words = (name) => name.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replaceAll("_", " ").toLowerCase().split(" ");
const spelled = {
    camelCase: (name) => words(name).map((word, at) => (at === 0 ? word : word[0].toUpperCase() + word.slice(1))).join(""),
    snake_case: (name) => words(name).join("_"),
    "kebab-case": (name) => words(name).join("-"),
    lowercase: (name) => name.toLowerCase(),
    PascalCase: (name) => name,
};
const spell = (rule, name) => (rule === undefined ? name : (spelled[rule] ?? ((as) => as))(name));

// Comments, and the mark Blood puts before a name that is one of its own words.
const without = (text) => text.replace(/\/\/[^\n]*/gu, "").replace(/\br#(?=[a-z])/gu, "");
// The body of the braces that open at `from`, and where they close.
const braced = (text, from) => {
    let depth = 0;
    for (let at = from; at < text.length; at += 1) {
        if (text[at] === "{") {
            depth += 1;
        } else if (text[at] === "}") {
            depth -= 1;
            if (depth === 0) {
                return { body: text.slice(from + 1, at), end: at + 1 };
            }
        }
    }
    return { body: text.slice(from + 1), end: text.length };
};

const RUST = {
    note: String.raw`#\[(?:[^\[\]]|\[[^\]]*\])*\]\s*`,
    value: (notes, key) => new RegExp(String.raw`\b${key}\s*=\s*"([^"]*)"`, "u").exec(notes)?.[1],
    flag: (notes, key) => new RegExp(String.raw`serde\([^)]*\b${key}\b(?!\s*=)`, "u").test(notes),
};
const BLOOD = {
    note: String.raw`@[\w.]+\((?:[^()]|\([^()]*\))*\)\s*`,
    value: (notes, key) => new RegExp(String.raw`\b${key}:\s*"([^"]*)"`, "u").exec(notes)?.[1],
    flag: (notes, key) => new RegExp(String.raw`\b${key}:\s*true`, "u").test(notes),
};

const fieldsOf = (tongue, body, rule) => {
    const fields = new Map();
    const flattened = [];
    for (const [, notes, name, type] of body.matchAll(new RegExp(String.raw`((?:${tongue.note})*)(?:pub )?\b([a-z]\w*): ((?:[^,\n(<{]|<[^\n]*>|\([^\n]*\))+)`, "gu"))) {
        if (tongue.flag(notes, "flatten")) {
            flattened.push(type.replace(/ = .*$/u, "").trim());
        } else if (!tongue.flag(notes, "skip")) {
            fields.set(tongue.value(notes, "rename") ?? spell(rule, name), type.replace(/ = .*$/u, "").trim());
        }
    }
    return { fields, flattened };
};

// A union's kinds, each with its fields where it holds some, or the type it holds whole.
const kindsOf = (tongue, body, rule) => {
    const kinds = new Map();
    const variant = new RegExp(String.raw`((?:${tongue.note})*)\b([A-Z]\w*)(?:\(([^\n]*)\))?(?: = "([^"]*)")?`, "uy");
    let at = 0;
    while (at < body.length) {
        variant.lastIndex = at;
        const found = variant.exec(body);
        if (found === null) {
            at += 1;
            continue;
        }
        const [whole, notes, name, holds, literal] = found;
        at += whole.length;
        const opens = /^\s*\{/u.exec(body.slice(at));
        const inside = opens === null ? undefined : braced(body, at + opens[0].length - 1);
        at = inside?.end ?? at;
        // One that also takes what it does not know (`Lane.Finished`) has a word of its own; a bare Other has none.
        if (!(tongue.flag(notes, "other") && name === "Other") && !tongue.flag(notes, "untagged")) {
            const own = tongue.value(notes, "rename_all");
            kinds.set(literal ?? tongue.value(notes, "rename") ?? spell(rule, name), inside === undefined ? { type: holds } : fieldsOf(tongue, inside.body, own));
        }
    }
    return kinds;
};

const typesIn = (tongue, source) => {
    const text = without(source);
    const types = new Map();
    for (const found of text.matchAll(new RegExp(String.raw`((?:${tongue.note})*)(?:pub )?(struct|enum) (\w+)(?:<[^>]*>)?\s*\{`, "gu"))) {
        const [whole, notes, shape, name] = found;
        const { body } = braced(text, found.index + whole.length - 1);
        const rule = tongue.value(notes, "rename_all");
        const tag = tongue.value(notes, "tag");
        const type = shape === "struct" ? { shape, ...fieldsOf(tongue, body, rule) } : { shape: tag === undefined ? "words" : "kinds", tag, kinds: kindsOf(tongue, body, rule) };
        types.set(name, [...(types.get(name) ?? []), type]);
    }
    return types;
};

export const rustTypes = (source) => typesIn(RUST, source);
export const bloodTypes = (source) => typesIn(BLOOD, source);

const inside = (type) => /^(?:[\w:.]*::)?(?:Option|Box|Vec|Lenient)<(.+)>$/u.exec(type.trim())?.[1];
const bare = (type) => {
    let named = type;
    for (let next = inside(named); next !== undefined; next = inside(named)) {
        named = next;
    }
    return named.replace(/^.*(?:::|\.)/u, "").trim();
};

// Two files may each call something `Role`: the one this schema is about shares the more of it.
const suits = (type, schemas) => {
    if (type.shape === "words") {
        return wordsOf(schemas).filter((word) => type.kinds.has(word)).length;
    }
    const keys = schemas.flatMap((one) => Object.keys(one.properties ?? {}));
    return type.shape === "kinds" ? Number(keys.includes(type.tag)) : keys.filter((key) => type.fields.has(key)).length;
};
const pick = (types, schemas) => (types ?? []).toSorted((left, right) => suits(right, schemas) - suits(left, schemas))[0];

// A schema's own alternatives, less the null of an absent one, each list read as what it lists.
const branches = (schema, root) => {
    if (schema === undefined || schema === true || schema === false) {
        return [];
    }
    if (typeof schema.$ref === "string") {
        return branches(schema.$ref.split("/").slice(1).reduce((at, key) => at?.[key], root), root);
    }
    const either = schema.anyOf ?? schema.oneOf ?? schema.allOf;
    if (either !== undefined) {
        return either.flatMap((one) => branches(one, root));
    }
    if (schema.type === "array") {
        return branches(schema.items, root);
    }
    return schema.type === "null" ? [] : [schema];
};
const wordsOf = (schemas) => schemas.flatMap((one) => one.enum ?? (typeof one.const === "string" ? [one.const] : []));

/**
 * What the schema `root` has that the type `name` leaves out: a word its enum lacks (`AgentStatus: "paused"`), a kind its union lacks
 * (`SystemEvent: kind "note"`), a field its struct does not hold (`AgentSummary.seal`).
 */
export const leftOut = (types, name, root) => {
    const out = new Set();
    const walked = new Set();
    const walk = (typeText, schemas) => {
        const type = bare(typeText);
        const known = pick(types.get(type), schemas);
        if (known === undefined || schemas.length === 0) {
            return;
        }
        const seen = `${type} ${JSON.stringify(schemas).slice(0, 400)}`;
        if (walked.has(seen)) {
            return;
        }
        walked.add(seen);
        if (known.shape === "words") {
            for (const word of wordsOf(schemas)) {
                if (!known.kinds.has(word)) {
                    out.add(`${type}: "${word}"`);
                }
            }
            return;
        }
        if (known.shape === "kinds") {
            for (const one of schemas) {
                for (const word of wordsOf(branches(one.properties?.[known.tag], root))) {
                    kindOf(type, known, word, one);
                }
            }
            return;
        }
        fields(type, known, schemas);
    };
    // One kind of a union: absent, held whole as a type of its own, or with its fields beside its tag.
    const kindOf = (type, known, word, schema) => {
        const kind = known.kinds.get(word);
        if (kind === undefined) {
            out.add(`${type}: ${known.tag} "${word}"`);
        } else if (kind.fields !== undefined) {
            fields(`${type}(${word})`, kind, [schema], known.tag);
        } else if (kind.type !== undefined) {
            walk(kind.type, [{ ...schema, properties: Object.fromEntries(Object.entries(schema.properties).filter(([key]) => key !== known.tag)) }]);
        }
    };
    const fields = (type, known, schemas, tag) => {
        const held = new Map();
        for (const one of schemas) {
            for (const [key, value] of Object.entries(one.properties ?? {})) {
                held.set(key, [...(held.get(key) ?? []), ...branches(value, root)]);
            }
        }
        // What a type of its own reads beside these: a struct's fields are this one's, a union says its own gaps, a map keeps all.
        const left = schemas.map((one) => ({ ...one, properties: Object.fromEntries(Object.entries(one.properties ?? {}).filter(([key]) => !known.fields.has(key))) }));
        const beside = known.flattened.map((other) => ({ other, found: pick(types.get(bare(other)), left) }));
        const lent = new Map(beside.flatMap(({ found }) => (found?.shape === "struct" ? [...found.fields] : [])));
        const open = beside.some(({ found }) => found?.shape !== "struct");
        for (const { other } of beside.filter(({ found }) => found !== undefined && found.shape !== "struct")) {
            walk(other, left);
        }
        for (const [key, value] of held) {
            const read = known.fields.get(key) ?? lent.get(key);
            if (read !== undefined) {
                walk(read, value);
            } else if (key !== tag && !open) {
                out.add(`${type}.${key}`);
            }
        }
    };
    walk(name, branches(root, root));
    return [...out];
};
