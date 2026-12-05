import { distinct, isFlag, isList, isObject, isScalar, isText, type Json, type JsonObject, present } from "./json.js";

// The vocabulary the projection (grammar-safe-schema.ts), the intersection (schema-meet.ts) and the check
// (grammar-subset.ts) share: what a projected schema is made of, and how each kind is read.

// A schema nothing satisfies (`false`, `{"not": {}}`, an empty enum). No grammar says it, so each place a schema goes
// decides what its absence means there: a property is left out, an array holds nothing.
export const NEVER = Symbol("never");
export type Projected = JsonObject | typeof NEVER;
export const isSchema = (value: Projected): value is JsonObject => value !== NEVER;

export const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"] as const;
export type TypeName = (typeof TYPES)[number];
const KNOWN_TYPES: ReadonlySet<string> = new Set(TYPES);
export const isTypeName = (value: Json | undefined): value is TypeName => isText(value) && KNOWN_TYPES.has(value);

// The types "any value" is spelled as, one alternative each (anyValue).
export const ANY_TYPES: readonly TypeName[] = ["string", "number", "boolean", "object", "array", "null"];

// The keywords of a projected schema that constrain a value; every other key on it is a note for the reader.
export const CONSTRAINTS: ReadonlySet<string> = new Set([
    "type",
    "enum",
    "const",
    "anyOf",
    "oneOf",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "prefixItems",
    "minItems",
    "maxItems",
    "minLength",
    "maxLength",
    "format",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
]);

export const notesOf = (node: JsonObject): JsonObject => Object.fromEntries(Object.entries(node).filter(([key]) => !CONSTRAINTS.has(key)));
export const constraintsOf = (node: JsonObject): JsonObject => Object.fromEntries(Object.entries(node).filter(([key]) => CONSTRAINTS.has(key)));

// The types a schema names, in its own order; undefined when it names none it could.
export const typesOf = (node: JsonObject): readonly TypeName[] | undefined => {
    const type = node["type"];
    if (isTypeName(type)) {
        return [type];
    }
    const named = isList(type) ? [...new Set(type.filter(isTypeName))] : [];
    return named.length > 0 ? named : undefined;
};

export interface Union {
    readonly key: "oneOf" | "anyOf";
    readonly alternatives: readonly Json[];
}

// A schema's alternatives. llama.cpp reads `oneOf` first where a schema carries both, and so does this.
export const unionOf = (node: JsonObject): Union | undefined => {
    const [one, any] = [node["oneOf"], node["anyOf"]];
    if (isList(one)) {
        return { key: "oneOf", alternatives: one };
    }
    return isList(any) ? { key: "anyOf", alternatives: any } : undefined;
};

// The values an enumerated schema lists; undefined for any other schema.
export const valuesOf = (node: JsonObject): readonly Json[] | undefined => {
    if (Object.hasOwn(node, "const")) {
        return [node["const"] ?? null];
    }
    const listed = node["enum"];
    return isList(listed) ? listed : undefined;
};

// "Any value", spelled as an alternative per type. Neither shorter spelling is read by everything: `{}` is an object
// to the old converter, which also refuses a typeless schema that carries a description, and a list of types
// (`type: ["string", "null"]`) is what llama.cpp cannot render the Hermes tool template for (grammar-subset.ts).
// Its object alternative says outright that it takes any key, as every object that names none does (`settled`).
export const anyValue = (notes: JsonObject = {}): JsonObject => ({
    ...notes,
    anyOf: ANY_TYPES.map((type) => (type === "object" ? { type, additionalProperties: true } : { type })),
});

// The type of an alternative that says only its type: `{type}`, or the object that says outright it takes any key.
const bareType = (alternative: Json): Json | undefined => {
    if (!isObject(alternative)) {
        return undefined;
    }
    const { type, additionalProperties: open, ...more } = alternative;
    return Object.keys(more).length === 0 && (open === undefined || (open === true && type === "object")) ? type : undefined;
};

export const isAny = (node: JsonObject): boolean => {
    const bare = unionOf(node)?.alternatives.map(bareType) ?? [];
    return valuesOf(node) === undefined && ANY_TYPES.every((type) => bare.includes(type));
};

// "Any value" with nothing said about it: the one a place may leave out entirely.
export const isBareAny = (node: JsonObject): boolean => isAny(node) && Object.keys(node).length === 1;

// The one value a schema of type `null` takes, listed: how "only null" is spelled outside a union (`settled`).
const NULL_ONLY: readonly Json[] = [null];

const settledChild = (child: Json): Json => (isObject(child) ? settled(child) : child);

const settledObject = (node: JsonObject): JsonObject => {
    const { properties, additionalProperties: additional } = node;
    const named = isObject(properties)
        ? Object.fromEntries(Object.entries(properties).map(([name, child]) => [name, settledChild(child)]))
        : undefined;
    // An object that names no properties takes any, and says so.
    const others = additional === undefined ? properties === undefined || undefined : settledChild(additional);
    return { ...node, ...present({ properties: named, additionalProperties: others }) };
};

/**
 * A projected schema in the spellings its readers need of it (grammar-subset.ts says which reader needs which), put
 * right in one last pass so that nothing which builds a schema has to know them:
 * - `type: "null"` stands only on an alternative of a union. Anywhere else "only null" is the value listed.
 * - an array names its `items`, as one schema: "any value" where it had none.
 * - an object that names no properties says `additionalProperties: true`.
 * The alternatives of "any value" itself stay bare, or an array of anything would never end.
 */
export const settled = (node: JsonObject, alternative = false): JsonObject => {
    const union = unionOf(node);
    if (union !== undefined) {
        return isAny(node) ? node : { ...node, [union.key]: union.alternatives.map((each) => (isObject(each) ? settled(each, true) : each)) };
    }
    if (node["type"] === "null" && !alternative) {
        return Object.fromEntries(Object.entries(node).map(([key, value]) => (key === "type" ? ["enum", NULL_ONLY] : [key, value])));
    }
    if (node["type"] === "array") {
        return { ...node, items: isObject(node["items"]) ? settled(node["items"]) : anyValue() };
    }
    return node["type"] === "object" ? settledObject(node) : node;
};

export const typeOfValue = (value: Json): TypeName => {
    if (value === null) {
        return "null";
    }
    if (isList(value)) {
        return "array";
    }
    if (isObject(value)) {
        return "object";
    }
    if (isText(value)) {
        return "string";
    }
    if (isFlag(value)) {
        return "boolean";
    }
    return Number.isInteger(value) ? "integer" : "number";
};

// Whether a schema of these types takes a value of this one: an integer is a number.
export const admits = (types: readonly TypeName[], type: TypeName): boolean =>
    types.includes(type) || (type === "integer" && types.includes("number"));

// These types in the order TYPES lists them, an integer among numbers counted as one of them.
const inOrder = (types: readonly TypeName[]): readonly TypeName[] =>
    TYPES.filter((known) => types.includes(known) && !(known === "integer" && types.includes("number")));

// The types a projected schema admits, where it says: its own, its values', or its alternatives' together.
export const admittedTypes = (node: JsonObject): readonly TypeName[] | undefined => {
    const values = valuesOf(node);
    if (values !== undefined) {
        return inOrder(values.map(typeOfValue));
    }
    const union = unionOf(node);
    if (union === undefined) {
        return typesOf(node);
    }
    const each = union.alternatives.map((alternative) => (isObject(alternative) ? admittedTypes(alternative) : undefined));
    return each.every((types) => types !== undefined) ? inOrder(each.flatMap((types) => types ?? [])) : undefined;
};

// The one type these come to, as it is written beside alternatives or listed values: one name or not at all
// (anyValue). Never `null`, which stands only on an alternative, nor `array`, which must name its items (`settled`).
const oneType = (types: readonly TypeName[] | undefined): TypeName | undefined => {
    const [only] = types ?? [];
    return types?.length === 1 && only !== "null" && only !== "array" ? only : undefined;
};

/** One schema for "any of these": itself when there is one, anything when one of them is, never when there is none. */
export const anyOfThese = (key: Union["key"], alternatives: readonly JsonObject[], notes: JsonObject = {}): Projected => {
    const kept = distinct(alternatives);
    const [only] = kept;
    if (only === undefined) {
        return NEVER;
    }
    if (kept.some(isAny) || isAny({ [key]: kept })) {
        return anyValue(notes);
    }
    if (kept.length === 1) {
        return { ...notesOf(only), ...notes, ...constraintsOf(only) };
    }
    // A union says its type beside its alternatives where they share one: llama.cpp reads the alternatives and never
    // the type beside them, and a reader that wants one on every schema (Ollama's tool struct) finds it.
    return present({ ...notes, type: oneType(admittedTypes({ [key]: kept })), [key]: kept });
};

/**
 * A schema of these types, each with the keywords its type reads: one schema for one type, an alternative per type for
 * more, since `type` is written as one name (anyValue).
 */
export const ofTypes = (types: readonly TypeName[], keywords: (type: TypeName) => JsonObject, notes: JsonObject): Projected =>
    anyOfThese(
        "anyOf",
        inOrder(types).map((type) => ({ type, ...keywords(type) })),
        notes,
    );

/**
 * The keywords of a schema that lists its values: the list, and the type of what it lists where they share one.
 * llama.cpp reads the values and never the type beside them, so the type a schema declared stands only while it takes
 * every value.
 */
export const listed = (values: readonly Json[], declared?: readonly TypeName[], keyword: "enum" | "const" = "enum"): JsonObject => {
    const stands = declared?.length === 1 && values.every((value) => admits(declared, typeOfValue(value)));
    const types = stands ? declared : inOrder(values.map(typeOfValue));
    const [only] = values;
    return present({
        type: oneType(types),
        ...(keyword === "const" && values.length === 1 && only !== undefined ? { const: only } : { enum: [...values] }),
    });
};

/** A schema that lists its values, under these notes. */
export const enumeration = (values: readonly Json[], notes: JsonObject): JsonObject => ({ ...notes, ...listed(values) });

// The old converter looks for `$ref` in every object of a tool's schema, data included, and reads what it finds as a
// string (acecd560~1 json-schema-to-grammar.cpp:848).
export const holdsRef = (value: Json): boolean => {
    if (isList(value)) {
        return value.some(holdsRef);
    }
    return isObject(value) && (Object.hasOwn(value, "$ref") || Object.values(value).some(holdsRef));
};

// Whether a keyword the projection does not read may ride along: a value that cannot hold a schema, or a default or
// example that holds no `$ref`.
export const carried = (key: string, value: Json): boolean =>
    isScalar(value) || (isList(value) && value.every(isScalar)) || ((key === "default" || key === "examples") && !holdsRef(value));
