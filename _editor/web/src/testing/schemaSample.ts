import { type core, toJSONSchema, type z } from "zod";

// The emptiest value a contract schema accepts, as a stand-in backend answers a route nobody scripted: optional fields
// left out, lists empty, a nullable left null, a string in the format it declares. Read off the schema's JSON Schema as
// the wire takes it in (`io: "input"`), so a pipe is sampled on its input side and a default is left for the schema to
// fill; the sample is then parsed by the schema itself, which says whether the guess holds.

/** A JSON value, as a backend answers on the wire. */
export type Wire = string | number | boolean | null | undefined | readonly Wire[] | { readonly [key: string]: Wire };

type Schema = core.JSONSchema.JSONSchema;
// A subschema as JSON Schema allows one: a schema, or `true`/`false` for anything/nothing.
type Node = core.JSONSchema._JSONSchema;

// Where a sample is being taken: the whole schema (whose `$defs` a `$ref` names), how deep, and the field it is for.
interface Place {
    readonly root: Schema;
    readonly depth: number;
    readonly field?: string;
}

const FORMATS = new Map([
    [`email`, `idle@example.test`],
    [`uuid`, `00000000-0000-4000-8000-000000000000`],
    [`guid`, `00000000-0000-4000-8000-000000000000`],
    [`uri`, `https://example.test/`],
    [`url`, `https://example.test/`],
    [`date-time`, `2026-01-01T00:00:00.000Z`],
    [`date`, `2026-01-01`],
    [`time`, `00:00:00`],
    [`duration`, `P1D`],
    [`ipv4`, `127.0.0.1`],
    [`ipv6`, `::1`],
    [`e164`, `+10000000000`],
    [`jwt`, `a.b.c`],
    [`cuid`, `cjld2cjxh0000qzrmn831i7rn`],
    [`cuid2`, `tz4a98xxat96iws9zmbrgj3a`],
    [`ulid`, `01ARZ3NDEKTSV4RRFFQ69G5FAV`],
    [`nanoid`, `V1StGXR8_Z5jdHi6B-myT`],
    [`lowercase`, `a`],
    [`uppercase`, `A`],
]);

// What a string held to a pattern may be, tried in turn where the plain guess does not match it: a wall clock's `HH:MM`.
const PATTERNED = [`00:00`, ...FORMATS.values()];

// A bare string under a moment's name (`expiresAt`, `renewsAt`) is a timestamp far ahead: an empty one parses to NaN,
// and a past one reads as lapsed, either of which sends a renewal round at once and again, which no backend answers.
const MOMENT_FIELD = /(?:At|Until|expires)$/u;
const FAR_AHEAD = `2099-01-01T00:00:00.000Z`;

// Deep enough for any contract answer; a recursive schema stops here rather than spinning.
const MAX_DEPTH = 40;

const deeper = (at: Place, field?: string): Place => (field === undefined ? { root: at.root, depth: at.depth + 1 } : { root: at.root, depth: at.depth + 1, field });

// The schema a node stands for, through a `$ref` to the root or one of its `$defs`; none for `true`, `false` or a
// reference this does not follow.
const resolved = (node: Node, root: Schema): Schema | undefined => {
    if (node === true || node === false) {
        return undefined;
    }
    const ref = node.$ref;
    if (ref === undefined) {
        return node;
    }
    return ref === `#` ? root : root.$defs?.[ref.replace(/^#\/\$defs\//u, ``)];
};

const sampleString = (schema: Schema, at: Place): string => {
    const guess =
        (schema.format === undefined ? undefined : FORMATS.get(schema.format)) ??
        (at.field !== undefined && MOMENT_FIELD.test(at.field) ? FAR_AHEAD : `x`.repeat(schema.minLength ?? 0));
    const pattern = schema.pattern === undefined ? undefined : new RegExp(schema.pattern, `u`);
    return pattern === undefined || pattern.test(guess) ? guess : (PATTERNED.find((value) => pattern.test(value)) ?? guess);
};

const sampleNumber = (schema: Schema): number => {
    const least = Math.max(0, schema.minimum ?? 0);
    const above = schema.exclusiveMinimum;
    return above === undefined || above === true || above === false || least > above ? least : Math.floor(above) + 1;
};

const sampleObject = (schema: Schema, at: Place): Wire => {
    const required = new Set(schema.required ?? []);
    return Object.fromEntries(
        Object.entries(schema.properties ?? {}).flatMap(([key, field]) => {
            const value = required.has(key) ? sampleOf(field, deeper(at, key)) : undefined;
            return value === undefined ? [] : [[key, value]];
        }),
    );
};

const sampleArray = (schema: Schema, at: Place): Wire => {
    if (schema.prefixItems !== undefined) {
        return schema.prefixItems.map((item) => sampleOf(item, deeper(at)));
    }
    const { items } = schema;
    return Array.from({ length: schema.minItems ?? 0 }, () => (items === undefined || Array.isArray(items) ? undefined : sampleOf(items, deeper(at))));
};

// What each JSON type samples as.
const BY_TYPE = new Map<core.JSONSchema.SchemaType, (schema: Schema, at: Place) => Wire>([
    [`object`, sampleObject],
    [`array`, sampleArray],
    [`string`, sampleString],
    [`number`, sampleNumber],
    [`integer`, sampleNumber],
    [`boolean`, () => false],
    [`null`, () => null],
]);

// A union: null where it allows null (the emptiest answer), else its first option.
const sampleOption = (options: readonly Schema[], at: Place): Wire =>
    options.some((option) => resolved(option, at.root)?.type === `null`) ? null : options[0] === undefined ? undefined : sampleOf(options[0], deeper(at, at.field));

// An intersection, as the one object its members' fields make together.
const joined = (members: readonly Schema[], root: Schema): Schema => {
    const parts = members.flatMap((member) => {
        const part = resolved(member, root);
        return part === undefined ? [] : [part];
    });
    return {
        type: `object`,
        properties: Object.assign({}, ...parts.map((part) => part.properties ?? {})),
        required: parts.flatMap((part) => part.required ?? []),
    };
};

const sampleOf = (node: Node, at: Place): Wire => {
    const schema = at.depth > MAX_DEPTH ? undefined : resolved(node, at.root);
    if (schema === undefined) {
        return undefined;
    }
    if (schema.const !== undefined) {
        return schema.const;
    }
    if (schema.enum !== undefined) {
        return schema.enum[0];
    }
    const options = schema.anyOf ?? schema.oneOf;
    if (options !== undefined) {
        return sampleOption(options, at);
    }
    if (schema.allOf !== undefined) {
        return sampleOf(joined(schema.allOf, at.root), deeper(at, at.field));
    }
    const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    return type === undefined ? undefined : BY_TYPE.get(type)?.(schema, at);
};

// The schema as the wire takes it in; nothing for one JSON Schema cannot say, which the parse below then refuses.
const wireSchema = (schema: z.ZodType): Schema | undefined => {
    try {
        return toJSONSchema(schema, { io: `input`, unrepresentable: `any` });
    } catch {
        // a schema with no JSON form samples as nothing, and its parse failing names the route as unparsed
        return undefined;
    }
};

/** The emptiest value `schema` parses, and whether it does (a refinement or a pattern can refuse every guess). */
export interface Sample {
    readonly value: Wire;
    readonly parses: boolean;
}

export const sampleAnswer = (schema: z.ZodType): Sample => {
    const root = wireSchema(schema);
    const value = root === undefined ? undefined : sampleOf(root, { root, depth: 0 });
    return { value, parses: schema.safeParse(value).success };
};
