import { INTEGER_BOUND, namesStayOpen, OPTIONAL_LIMIT } from "./grammar-subset.js";
import { isList, isNumber, isObject, isText, type Json, type JsonObject, present, same } from "./json.js";
import {
    admits,
    admittedTypes,
    anyOfThese,
    constraintsOf,
    enumeration,
    isAny,
    isSchema,
    NEVER,
    notesOf,
    ofTypes,
    type Projected,
    type TypeName,
    typeOfValue,
    TYPES,
    typesOf,
    unionOf,
    valuesOf,
} from "./schema-parts.js";

// What two projected schemas both admit, for `allOf` and for what stands beside a `$ref` or a union. llama.cpp reads
// none of the three reliably (grammar-subset.ts), so the projection writes the intersection out as one schema.

const tighter = (a: Json | undefined, b: Json | undefined, pick: (a: number, b: number) => number): number | undefined => {
    if (isNumber(a) && isNumber(b)) {
        return pick(a, b);
    }
    if (isNumber(a)) {
        return a;
    }
    return isNumber(b) ? b : undefined;
};

const namesOf = (required: Json | undefined): readonly string[] => (isList(required) ? required.filter(isText) : []);

interface NarrowedProperties {
    readonly properties: JsonObject | undefined;
    // The names both schemas give a schema that nothing satisfies together: left out, and no longer required.
    readonly unsatisfiable: readonly string[];
}

// Every property either schema names, the shared ones narrowed.
const bothProperties = (a: Json | undefined, b: Json | undefined): NarrowedProperties => {
    if (!isObject(a) || !isObject(b)) {
        return { properties: isObject(a) ? a : isObject(b) ? b : undefined, unsatisfiable: [] };
    }
    const narrowed = Object.entries(b).map(([name, schema]) => {
        const held = Object.hasOwn(a, name) ? a[name] : undefined;
        return [name, isObject(held) && isObject(schema) ? both(held, schema) : (held ?? schema)] as const;
    });
    const unsatisfiable = narrowed.flatMap(([name, schema]) => (schema === NEVER ? [name] : []));
    const kept = narrowed.flatMap(([name, schema]) => (schema === NEVER ? [] : [[name, schema] as const]));
    const properties = Object.fromEntries([...Object.entries(a).filter(([name]) => !unsatisfiable.includes(name)), ...kept]);
    return { properties, unsatisfiable };
};

// `false` from either closes the object; two schemas narrow each other; one schema is the rule for both.
const bothAdditional = (a: Json | undefined, b: Json | undefined): Json | undefined => {
    if (a === false || b === false) {
        return false;
    }
    if (isObject(a) && isObject(b)) {
        const narrowed = both(a, b);
        return narrowed === NEVER ? false : narrowed;
    }
    if (isObject(a) || isObject(b)) {
        return isObject(a) ? a : b;
    }
    return a ?? b;
};

/**
 * An object's keywords as every llama.cpp writes them (grammar-subset.ts): open only while "any key but these" can be
 * written for its names, in which case the grammar names the properties alone; and with no more optional properties
 * than one grammar chains, past which it is written as any object. No tool here comes near either.
 */
export const objectFields = (
    properties: JsonObject | undefined,
    required: readonly string[] | undefined,
    additional: Json | undefined,
): JsonObject => {
    const names = Object.keys(properties ?? {});
    if (names.filter((name) => required?.includes(name) !== true).length > OPTIONAL_LIMIT) {
        return {};
    }
    return present({ properties, required, additionalProperties: additional === false || namesStayOpen(names) ? additional : undefined });
};

// A minimum and a maximum together. A minimum above its maximum hangs the grammar parser (grammar-subset.ts), and
// nothing satisfies it anyway, so the maximum stands alone.
const range = (low: number | undefined, high: number | undefined): readonly [number | undefined, number | undefined] =>
    low !== undefined && high !== undefined && low > high ? [undefined, high] : [low, high];

const bothObjects = (a: JsonObject, b: JsonObject): JsonObject => {
    const { properties, unsatisfiable } = bothProperties(a["properties"], b["properties"]);
    const required = [...new Set([...namesOf(a["required"]), ...namesOf(b["required"])])].filter((name) => !unsatisfiable.includes(name));
    const listed = isList(a["required"]) || isList(b["required"]) ? required : undefined;
    return objectFields(properties, listed, bothAdditional(a["additionalProperties"], b["additionalProperties"]));
};

const bothArrays = (a: JsonObject, b: JsonObject): JsonObject => {
    const [ia, ib] = [a["items"], b["items"]];
    const narrowed = isObject(ia) && isObject(ib) ? both(ia, ib) : (ia ?? ib);
    // Items nothing satisfies leave the empty array.
    const [minItems, maxItems] = range(
        tighter(a["minItems"], b["minItems"], Math.max),
        narrowed === NEVER ? 0 : tighter(a["maxItems"], b["maxItems"], Math.min),
    );
    return present({ items: narrowed === NEVER ? undefined : narrowed, minItems, maxItems });
};

const bothStrings = (a: JsonObject, b: JsonObject): JsonObject => {
    const [minLength, maxLength] = range(tighter(a["minLength"], b["minLength"], Math.max), tighter(a["maxLength"], b["maxLength"], Math.min));
    return present({ minLength, maxLength, format: a["format"] ?? b["format"] });
};

const within = (bound: Json | undefined): number | undefined => (isNumber(bound) && Math.abs(bound) < INTEGER_BOUND ? bound : undefined);

/**
 * A number's bounds as an integer carries them: none at or past the int32 range (grammar-subset.ts INTEGER_BOUND), and
 * none at all where they leave no integer between them, which the converter writes a rule nothing matches for.
 */
export const integerBounds = (bounds: JsonObject): JsonObject => {
    const [minimum, maximum] = [within(bounds["minimum"]), within(bounds["maximum"])];
    const [exclusiveMinimum, exclusiveMaximum] = [within(bounds["exclusiveMinimum"]), within(bounds["exclusiveMaximum"])];
    const least = Math.max(Math.ceil(minimum ?? -Infinity), Math.floor(exclusiveMinimum ?? -Infinity) + 1);
    const most = Math.min(Math.floor(maximum ?? Infinity), Math.ceil(exclusiveMaximum ?? Infinity) - 1);
    return least > most ? {} : present({ minimum, maximum, exclusiveMinimum, exclusiveMaximum });
};

const bothNumbers = (a: JsonObject, b: JsonObject, integer: boolean): JsonObject => {
    const bounds = present({
        minimum: tighter(a["minimum"], b["minimum"], Math.max),
        maximum: tighter(a["maximum"], b["maximum"], Math.min),
        exclusiveMinimum: tighter(a["exclusiveMinimum"], b["exclusiveMinimum"], Math.max),
        exclusiveMaximum: tighter(a["exclusiveMaximum"], b["exclusiveMaximum"], Math.min),
    });
    return integer ? integerBounds(bounds) : bounds;
};

// The listed values both admit: those in both lists, or those of one list the other schema's types take.
const bothEnumerated = (a: JsonObject, b: JsonObject, notes: JsonObject): Projected => {
    const [va, vb] = [valuesOf(a), valuesOf(b)];
    const listed = va ?? vb ?? [];
    const types = typesOf(va === undefined ? a : b);
    const kept = listed.filter((value) => {
        if (va !== undefined && vb !== undefined) {
            return vb.some((candidate) => same(candidate, value));
        }
        return types === undefined || admits(types, typeOfValue(value));
    });
    return kept.length === 0 ? NEVER : enumeration(kept, notes);
};

// What both say of one type's keywords.
const bothKeywords = (type: TypeName, a: JsonObject, b: JsonObject): JsonObject => {
    if (type === "object") {
        return bothObjects(a, b);
    }
    if (type === "array") {
        return bothArrays(a, b);
    }
    if (type === "string") {
        return bothStrings(a, b);
    }
    return type === "integer" || type === "number" ? bothNumbers(a, b, type === "integer") : {};
};

const bothTyped = (a: JsonObject, b: JsonObject, notes: JsonObject): Projected => {
    const [ta, tb] = [typesOf(a) ?? [], typesOf(b) ?? []];
    return ofTypes(
        TYPES.filter((type) => admits(ta, type) && admits(tb, type)),
        (type) => bothKeywords(type, a, b),
        notes,
    );
};

// A union narrowed by a schema is each alternative narrowed by it.
const narrowedUnion = (holder: JsonObject, other: JsonObject, notes: JsonObject): Projected | undefined => {
    const union = unionOf(holder);
    if (union === undefined) {
        return undefined;
    }
    const narrowing = constraintsOf(other);
    const alternatives = union.alternatives.flatMap((alternative) => {
        const narrowed = isObject(alternative) ? both(alternative, narrowing) : NEVER;
        return isSchema(narrowed) ? [narrowed] : [];
    });
    return anyOfThese(union.key, alternatives, notes);
};

// Whether a schema says only its types, and they take everything the other admits: it then narrows nothing.
const takesAll = (wide: JsonObject, narrow: JsonObject): boolean => {
    const [types, admitted] = [typesOf(wide), admittedTypes(narrow)];
    return Object.keys(wide).length === 1 && types !== undefined && admitted !== undefined && admitted.every((type) => admits(types, type));
};

/** What both schemas admit, as one schema; `a`'s notes win where both carry one. */
export const both = (a: Projected, b: Projected): Projected => {
    if (a === NEVER || b === NEVER) {
        return NEVER;
    }
    // The schema itself where the other only names types it already keeps to, so what was published stays as it was.
    if (takesAll(b, a)) {
        return a;
    }
    if (takesAll(a, b)) {
        return b;
    }
    if (isAny(a)) {
        return { ...notesOf(b), ...notesOf(a), ...constraintsOf(b) };
    }
    if (isAny(b)) {
        return { ...notesOf(b), ...a };
    }
    const notes = { ...notesOf(b), ...notesOf(a) };
    const union = narrowedUnion(a, b, notes) ?? narrowedUnion(b, a, notes);
    if (union !== undefined) {
        return union;
    }
    return valuesOf(a) !== undefined || valuesOf(b) !== undefined ? bothEnumerated(a, b, notes) : bothTyped(a, b, notes);
};
