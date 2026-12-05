import { DEPTH_LIMIT, grammarUnsafe } from "./grammar-subset.js";
import { distinct, isCount, isList, isNumber, isObject, isText, type Json, type JsonObject, present } from "./json.js";
import { both, integerBounds, objectFields } from "./schema-meet.js";
import {
    admittedTypes,
    anyOfThese,
    anyValue,
    carried,
    constraintsOf,
    enumeration,
    holdsRef,
    isAny,
    isBareAny,
    isSchema,
    listed,
    NEVER,
    notesOf,
    ofTypes,
    type Projected,
    type TypeName,
    typesOf,
    type Union,
    unionOf,
    valuesOf,
    settled,
} from "./schema-parts.js";

/* A TOOL'S INPUT SCHEMA AS A LOCAL MODEL'S SERVER CAN READ IT.

   grammar-subset.ts says what llama.cpp's grammar converter refuses and what it misreads. This is the projection of
   any schema into the subset every generation reads the same way: lossless where the subset can say the same thing
   (a closed tuple by its length, a boolean subschema by what it means in its place, a `$ref` written out, an `allOf`
   as its intersection, "any value" as its types), and where it cannot, the constraint moves into the description
   and the tool's own validation still answers the call. Total: whatever it is given, what it returns passes
   `grammarUnsafe`, so no server's schema can fail a turn's whole tool set. */

// The longest bound left in the grammar. Each unit of `x{0,n}` becomes a grammar rule of its own (llama-grammar.cpp
// handle_repetitions), so a length in the thousands is thousands of rules for a limit the tool checks anyway; past this
// the bound is said in the description instead. llama.cpp itself refuses past 2000.
export const REPETITION_KEPT = 256;

// How deep the projection writes. Two levels under the check's limit: a tuple that goes on and a union over the root
// are each rewritten one level deeper than they were read.
const DEPTH_WRITTEN = DEPTH_LIMIT - 2;

// How many nodes one schema may expand to once its `$ref`s are written out: a shared definition is repeated at each
// use, and past this each further node is "any value".
const NODE_BUDGET = 5000;

// A pattern longer than this explains nothing to a model; it is dropped rather than quoted.
const PATTERN_QUOTED = 120;

// A record whose keys are spelled out (`propertyNames.enum`) is written as that many properties, up to this many.
const KEYS_SPELLED = 64;

// Every keyword the projection reads, rewrites or drops. Any other key is carried when it cannot hold a schema.
const READ: ReadonlySet<string> = new Set([
    "$ref",
    "$defs",
    "definitions",
    "$schema",
    "$id",
    "$anchor",
    "$comment",
    "$dynamicRef",
    "$dynamicAnchor",
    "$vocabulary",
    "type",
    "enum",
    "const",
    "anyOf",
    "oneOf",
    "allOf",
    "not",
    "if",
    "then",
    "else",
    "properties",
    "required",
    "additionalProperties",
    "patternProperties",
    "propertyNames",
    "unevaluatedProperties",
    "dependentSchemas",
    "dependentRequired",
    "dependencies",
    "items",
    "prefixItems",
    "additionalItems",
    "unevaluatedItems",
    "contains",
    "minItems",
    "maxItems",
    "minLength",
    "maxLength",
    "pattern",
    "format",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "contentSchema",
    "description",
]);

interface Walk {
    // The document `$ref`s resolve in: the tool's whole input schema.
    readonly root: Json;
    // The references being written out on the way here, so one that names itself ends.
    readonly open: readonly string[];
    readonly depth: number;
    readonly budget: { nodes: number };
}

const unescaped = (token: string): string => {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    try {
        return decodeURIComponent(key);
    } catch {
        // allow(silent-catch): a token that is not percent-encoded is the key as written.
        return key;
    }
};

// A JSON pointer into the same document, `#` or `#/…`; anything else (another document, an anchor) names nothing here.
const resolved = (root: Json, ref: string): Json | undefined => {
    if (ref === "#") {
        return root;
    }
    if (!ref.startsWith("#/")) {
        return undefined;
    }
    let target: Json | undefined = root;
    for (const token of ref.slice(2).split("/")) {
        const key = unescaped(token);
        if (isList(target)) {
            target = target[Number(key)];
        } else if (isObject(target) && Object.hasOwn(target, key)) {
            target = target[key];
        } else {
            return undefined;
        }
    }
    return target;
};

// A minimum and a maximum count as the grammar can carry them; one past what is kept becomes a sentence instead.
const counts = (raw: JsonObject, low: string, high: string, unit: string, notes: string[]): JsonObject => {
    const [given, most] = [raw[low], raw[high]];
    let [min, max] = [isCount(given) ? given : undefined, isCount(most) ? most : undefined];
    if (min !== undefined && min > REPETITION_KEPT) {
        notes.push(`At least ${min} ${unit}.`);
        min = undefined;
    }
    if (max !== undefined && max > REPETITION_KEPT) {
        notes.push(`At most ${max} ${unit}.`);
        max = undefined;
    }
    if (min !== undefined && max !== undefined && min > max) {
        min = undefined;
    }
    return present({ [low]: min, [high]: max });
};

// One word for a schema, for the sentence that names a tuple's positions.
const labelOf = (node: JsonObject): string => {
    const types = admittedTypes(node);
    return types === undefined || isAny(node) ? "value" : types.join(" or ");
};

interface ProjectedProperties {
    readonly properties: JsonObject | undefined;
    // The names whose schema nothing satisfies: left out, and no longer required.
    readonly unsatisfiable: readonly string[];
}

const propertiesOf = (given: Json | undefined, walk: Walk): ProjectedProperties => {
    if (!isObject(given)) {
        return { properties: undefined, unsatisfiable: [] };
    }
    // A property named `$ref` is a reference to the old converter wherever it stands, so it is one no schema can name.
    const projected = Object.entries(given).map(([name, child]) => [name, name === "$ref" ? NEVER : project(child, walk)] as const);
    return {
        properties: Object.fromEntries(projected.flatMap(([name, schema]) => (isSchema(schema) ? [[name, schema] as const] : []))),
        unsatisfiable: projected.flatMap(([name, schema]) => (isSchema(schema) ? [] : [name])),
    };
};

const additionalOf = (given: Json | undefined, walk: Walk): Json | undefined => {
    if (!isObject(given)) {
        return given === true || given === false ? given : undefined;
    }
    const projected = project(given, walk);
    if (projected === NEVER) {
        return false;
    }
    // `{}` here is "objects only" to the old converter; `true` is any value to both.
    return isBareAny(projected) ? true : projected;
};

// The keys of a record that spells them out (zod's z.record over an enum), when it is small enough to write as
// properties: the grammar then names the keys, where `propertyNames` is not read at all.
const spelledKeys = (names: Json | undefined, additional: Json | undefined): readonly string[] | undefined => {
    const spelled = isObject(names) ? valuesOf(names) : undefined;
    if (spelled === undefined || spelled.length > KEYS_SPELLED || !(additional === true || isObject(additional))) {
        return undefined;
    }
    const keys = spelled.filter(isText);
    return keys.length === spelled.length ? keys : undefined;
};

const objectKeywords = (raw: JsonObject, walk: Walk): JsonObject => {
    const { properties: named, unsatisfiable } = propertiesOf(raw["properties"], walk);
    let properties = named;
    // The object stays open for the property that could not be named, so a call may still carry it.
    let additional = unsatisfiable.includes("$ref") ? true : additionalOf(raw["additionalProperties"], walk);
    const keys = spelledKeys(raw["propertyNames"], additional);
    if (keys !== undefined) {
        const value = isObject(additional) ? additional : anyValue();
        properties = { ...Object.fromEntries(keys.map((key) => [key, value] as const)), ...properties };
        additional = false;
    }
    const patterned = raw["patternProperties"];
    // Keys matched by a pattern are keys the grammar cannot name: left open, or the object would admit none of them.
    if (isObject(patterned) && Object.keys(patterned).length > 0 && properties !== undefined && !isObject(additional)) {
        additional = true;
    }
    const required = raw["required"];
    const names = isList(required) ? [...new Set(required.filter(isText))].filter((name) => !unsatisfiable.includes(name)) : undefined;
    return objectFields(properties, names, additional);
};

// A tuple, by the keyword that lists its positions and the one that says what may follow them.
interface Tuple {
    readonly slots: readonly Json[];
    readonly beyond: Json | undefined;
}

const tupleOf = (raw: JsonObject): Tuple | undefined => {
    const [prefix, items] = [raw["prefixItems"], raw["items"]];
    if (isList(prefix)) {
        return { slots: prefix, beyond: items };
    }
    // Draft-07 lists the positions under `items` and says what follows under `additionalItems`.
    return isList(items) ? { slots: items, beyond: raw["additionalItems"] } : undefined;
};

// An array's limits under this maximum, and no minimum above it: a minimum above its maximum hangs the grammar parser.
const capped = (limits: JsonObject, most: number): JsonObject => {
    const [least, given] = [limits["minItems"], limits["maxItems"]];
    const maxItems = isCount(given) ? Math.min(given, most) : most;
    return present({ ...limits, minItems: isCount(least) && least > maxItems ? undefined : least, maxItems });
};

// What a tuple says of the items after its positions, for the sentence that names them.
const afterOf = (rest: Projected): string => {
    if (rest === NEVER) {
        return "";
    }
    return isAny(rest) ? ", then anything" : `, then any number of ${labelOf(rest)}`;
};

// A tuple, as the one array every reader takes (grammar-subset.ts): `items` beside the positions is read in their
// place, positions alone leave an array with no `items`, and a list under `items` is draft-07's, each of which some
// reader refuses. So the array holds any of its positions' schemas, its length closes it, and the order is said where
// that loses it. A tuple of one schema throughout, the usual `[x, y]`, loses nothing.
const tupleKeywords = (tuple: Tuple, limits: JsonObject, walk: Walk, notes: string[]): JsonObject => {
    const most = limits["maxItems"];
    const said = tuple.beyond === undefined || tuple.beyond === true ? anyValue() : project(tuple.beyond, walk);
    // A maximum no longer than the positions closes the tuple as surely as `items: false` does.
    const rest = isCount(most) && most <= tuple.slots.length ? NEVER : said;
    const slots = tuple.slots.slice(0, isCount(most) ? most : undefined).map((slot) => {
        const projected = project(slot, walk);
        return isSchema(projected) ? projected : anyValue();
    });
    const members = rest === NEVER ? slots : [...slots, rest];
    if (slots.length > 0 && distinct(members).length > 1) {
        notes.push(`Items by position: ${slots.map(labelOf).join(", ")}${afterOf(rest)}.`);
    }
    const items = anyOfThese("anyOf", members);
    return present({ ...(rest === NEVER ? capped(limits, slots.length) : limits), items: isSchema(items) && !isBareAny(items) ? items : undefined });
};

const arrayKeywords = (raw: JsonObject, walk: Walk, notes: string[]): JsonObject => {
    const limits = counts(raw, "minItems", "maxItems", "items", notes);
    const tuple = tupleOf(raw);
    if (tuple !== undefined) {
        return tupleKeywords(tuple, limits, walk, notes);
    }
    const items = raw["items"] === undefined ? undefined : project(raw["items"], walk);
    if (items === NEVER) {
        return capped(limits, 0);
    }
    // An array of anything is left to say so in the one spelling every reader takes (schema-parts.ts `settled`).
    return items === undefined || isBareAny(items) ? limits : { ...limits, items };
};

const stringKeywords = (raw: JsonObject, notes: string[]): JsonObject => {
    const [format, pattern] = [raw["format"], raw["pattern"]];
    // A format's own pattern (zod writes both) says nothing the format's name does not.
    if (isText(pattern) && !isText(format) && pattern.length <= PATTERN_QUOTED) {
        notes.push(`Must match the pattern ${pattern}`);
    }
    return present({ ...counts(raw, "minLength", "maxLength", "characters", notes), format: isText(format) ? format : undefined });
};

// One bound, and the same bound said exclusively.
interface Bound {
    readonly inclusive: number | undefined;
    readonly exclusive: number | undefined;
}

// Draft-04 says exclusivity as a boolean beside the bound; llama.cpp reads the keyword as the bound itself.
const boundOf = (inclusive: Json | undefined, exclusive: Json | undefined): Bound => {
    const bound = isNumber(inclusive) ? inclusive : undefined;
    if (exclusive === true) {
        return { inclusive: undefined, exclusive: bound };
    }
    return { inclusive: bound, exclusive: isNumber(exclusive) ? exclusive : undefined };
};

const numberKeywords = (raw: JsonObject, integer: boolean): JsonObject => {
    const low = boundOf(raw["minimum"], raw["exclusiveMinimum"]);
    const high = boundOf(raw["maximum"], raw["exclusiveMaximum"]);
    const bounds = present({ minimum: low.inclusive, maximum: high.inclusive, exclusiveMinimum: low.exclusive, exclusiveMaximum: high.exclusive });
    return integer ? integerBounds(bounds) : bounds;
};

// The type llama.cpp itself reads off a schema that names none (7f6ead10 json-schema.cpp:304-318).
const impliedTypes = (raw: JsonObject): readonly TypeName[] => {
    if (isObject(raw["properties"]) || (raw["additionalProperties"] !== undefined && raw["additionalProperties"] !== true)) {
        return ["object"];
    }
    if (raw["items"] !== undefined || raw["prefixItems"] !== undefined) {
        return ["array"];
    }
    return raw["pattern"] !== undefined || raw["minLength"] !== undefined || raw["maxLength"] !== undefined || isText(raw["format"])
        ? ["string"]
        : [];
};

// The schema again in its own key order: the keywords the projection worked out, and whatever else may ride along.
const rebuilt = (raw: JsonObject, worked: JsonObject, notes: readonly string[]): JsonObject => {
    const description = raw["description"];
    const said = [isText(description) ? description : "", ...notes].filter((text) => text !== "").join(" ");
    const fields: JsonObject = said === "" ? worked : { ...worked, description: said };
    const inPlace = Object.entries(raw).flatMap(([key, value]) => {
        const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
        if (field !== undefined) {
            return [[key, field] as const];
        }
        return !READ.has(key) && carried(key, value) ? [[key, value] as const] : [];
    });
    return Object.fromEntries([...inPlace, ...Object.entries(fields).filter(([key]) => !Object.hasOwn(raw, key))]);
};

// The keywords one type reads off a schema.
const keywordsOf = (type: TypeName, raw: JsonObject, walk: Walk, notes: string[]): JsonObject => {
    if (type === "object") {
        return objectKeywords(raw, walk);
    }
    if (type === "array") {
        return arrayKeywords(raw, walk, notes);
    }
    if (type === "string") {
        return stringKeywords(raw, notes);
    }
    return type === "integer" || type === "number" ? numberKeywords(raw, type === "integer") : {};
};

const typed = (raw: JsonObject, walk: Walk): Projected => {
    const types = typesOf(raw) ?? impliedTypes(raw);
    const notes: string[] = [];
    const [only] = types;
    if (only === undefined) {
        return anyValue(rebuilt(raw, {}, notes));
    }
    if (types.length === 1) {
        return rebuilt(raw, { type: only, ...keywordsOf(only, raw, walk, notes) }, notes);
    }
    // Several types are an alternative each, with the keywords its type reads: a list under `type` is what one chat
    // template cannot be rendered for (grammar-subset.ts).
    const keywords = new Map(types.map((type) => [type, keywordsOf(type, raw, walk, notes)] as const));
    return ofTypes(types, (type) => keywords.get(type) ?? {}, rebuilt(raw, {}, notes));
};

const enumerated = (raw: JsonObject, values: readonly Json[]): Projected => {
    if (values.length === 0) {
        return NEVER;
    }
    // A value that holds `$ref` cannot be listed for the old converter, which reads it as a reference: the schema then
    // admits anything.
    if (values.some(holdsRef)) {
        return anyValue(rebuilt(raw, {}, []));
    }
    return rebuilt(raw, listed(values, typesOf(raw), Object.hasOwn(raw, "const") ? "const" : "enum"), []);
};

const union = (raw: JsonObject, found: Union, walk: Walk): Projected => {
    const { oneOf: _one, anyOf: _any, ...own } = raw;
    // llama.cpp reads a union's alternatives and drops what stands beside them, so that is written into each.
    const beside = project(own, walk);
    if (beside === NEVER) {
        return NEVER;
    }
    const narrowing = constraintsOf(beside);
    const alternatives = found.alternatives.flatMap((alternative) => {
        const projected = project(alternative, walk);
        const narrowed = isAny(beside) ? projected : both(projected, narrowing);
        return isSchema(narrowed) ? [narrowed] : [];
    });
    return anyOfThese(found.key, alternatives, notesOf(beside));
};

const referenced = (raw: JsonObject, walk: Walk): Projected => {
    const { $ref: ref, ...own } = raw;
    const beside = project(own, walk);
    const target = isText(ref) && !walk.open.includes(ref) ? resolved(walk.root, ref) : undefined;
    // A reference that names nothing here, or itself again: what it holds is not said, so it admits anything.
    if (!isText(ref) || target === undefined) {
        return beside;
    }
    return both(beside, project(target, { ...walk, open: [...walk.open, ref] }));
};

const project = (raw: Json, outer: Walk): Projected => {
    if (raw === false) {
        return NEVER;
    }
    if (!isObject(raw)) {
        return anyValue();
    }
    outer.budget.nodes -= 1;
    if (outer.depth >= DEPTH_WRITTEN || outer.budget.nodes < 0) {
        return anyValue(rebuilt(raw, {}, []));
    }
    const walk = { ...outer, depth: outer.depth + 1 };
    const [not, parts] = [raw["not"], raw["allOf"]];
    // Zod's never. Any other `not` is a narrowing no grammar says, and is dropped with the rest it does not read.
    if (isObject(not) && Object.keys(not).length === 0) {
        return NEVER;
    }
    if (raw["$ref"] !== undefined) {
        return referenced(raw, walk);
    }
    if (isList(parts)) {
        const { allOf: _parts, ...own } = raw;
        return [own, ...parts].map((part) => project(part, walk)).reduce(both);
    }
    const found = unionOf(raw);
    if (found !== undefined) {
        return union(raw, found, walk);
    }
    const values = valuesOf(raw);
    return values === undefined ? typed(raw, walk) : enumerated(raw, values);
};

const requiredOf = (variant: JsonObject): readonly string[] => {
    const required = variant["required"];
    return isList(required) ? required.filter(isText) : [];
};

const propertyOf = (variant: JsonObject, name: string): JsonObject | undefined => {
    const properties = variant["properties"];
    const property = isObject(properties) && Object.hasOwn(properties, name) ? properties[name] : undefined;
    return isObject(property) ? property : undefined;
};

// One property across the variants that name it: their values in one list where each lists its own (a discriminator),
// any of their schemas otherwise.
const mergedProperty = (variants: readonly JsonObject[]): Projected => {
    const each = variants.map(valuesOf);
    const [first] = variants;
    if (first !== undefined && each.every((values) => values !== undefined)) {
        return enumeration(distinct(each.flatMap((values) => values ?? [])), notesOf(first));
    }
    return anyOfThese("anyOf", variants);
};

// What one variant requires, its fixed values spelled out: `action="add", address`.
const requirementsOf = (variant: JsonObject): string => {
    const required = requiredOf(variant).map((name) => {
        const values = valuesOf(propertyOf(variant, name) ?? {});
        return values?.length === 1 ? `${name}=${JSON.stringify(values[0])}` : name;
    });
    return required.length === 0 ? "no keys" : required.join(", ");
};

const isOpen = (variant: JsonObject): boolean =>
    !isObject(variant["properties"]) || (variant["additionalProperties"] !== undefined && variant["additionalProperties"] !== false);

// The variants of a union over the root as one object: every property any of them names, required where all require it.
const mergedVariants = (variants: readonly JsonObject[], notes: JsonObject): JsonObject => {
    const names = [...new Set(variants.flatMap((variant) => Object.keys(isObject(variant["properties"]) ? variant["properties"] : {})))];
    const properties = Object.fromEntries(
        names.flatMap((name) => {
            const merged = mergedProperty(variants.map((variant) => propertyOf(variant, name)).filter((property) => property !== undefined));
            return isSchema(merged) ? [[name, merged] as const] : [];
        }),
    );
    const required = names.filter((name) => variants.every((variant) => requiredOf(variant).includes(name)));
    const description = notes["description"];
    const said = `One of ${variants.length} forms, by required keys: ${variants.map(requirementsOf).join(" | ")}.`;
    return {
        ...notes,
        description: isText(description) ? `${description} ${said}` : said,
        type: "object",
        ...objectFields(properties, required.length === 0 ? undefined : required, variants.some(isOpen) ? true : undefined),
    };
};

// A union's alternatives, the alternatives of a union among them written out in its place.
const leavesOf = (node: JsonObject): readonly Json[] => {
    const found = unionOf(node);
    return found === undefined
        ? [node]
        : found.alternatives.flatMap((alternative) => (isObject(alternative) ? leavesOf(alternative) : [alternative]));
};

const isPlainObject = (leaf: Json): leaf is JsonObject =>
    isObject(leaf) && unionOf(leaf) === undefined && valuesOf(leaf) === undefined && typesOf(leaf)?.includes("object") === true;

// A tool's arguments are one object, which is all a chat-completions `parameters` may be: what the schema admits of
// objects, a union of them merged into the one object that admits each, and the open object when it admits none.
const asRoot = (node: Projected): JsonObject => {
    const objects = both(node, { type: "object" });
    if (objects === NEVER) {
        return { ...(node === NEVER ? undefined : notesOf(node)), type: "object" };
    }
    // What nearly every tool publishes: one object, returned as it was projected.
    if (isPlainObject(objects)) {
        return objects;
    }
    const leaves = leavesOf(objects);
    const variants = leaves.filter(isPlainObject);
    // An alternative that is not an object of properties (one that lists whole values) is one the merge cannot hold.
    return variants.length === leaves.length ? mergedVariants(variants, notesOf(objects)) : { ...notesOf(objects), type: "object" };
};

/** The projection alone, which the suites hold to `grammarUnsafe`; everything else calls `grammarSafeSchema`. */
export const projectedSchema = (schema: Json | undefined): JsonObject =>
    settled(asRoot(project(schema ?? {}, { root: schema ?? {}, open: ["#"], depth: 0, budget: { nodes: NODE_BUDGET } })));

/**
 * A tool's input schema as every llama.cpp generation converts it: the projection, and the open object in its place
 * should the projection ever leave the subset, so one schema cannot fail a turn's whole tool set.
 */
export const grammarSafeSchema = (schema: Json | undefined): JsonObject => {
    const projected = projectedSchema(schema);
    if (grammarUnsafe(projected).length === 0) {
        return projected;
    }
    const description = isObject(schema) ? schema["description"] : undefined;
    return present({ type: "object", description: isText(description) ? description : undefined, additionalProperties: true });
};

// One listed tool. A tool with no description is refused by the builds of 2025-12 ("Failed to parse tools",
// grammar-subset.ts), so its name stands in for one. Anything that is not a tool with a schema is left as it came.
const safeTool = (tool: Json): Json => {
    if (!isObject(tool) || !isText(tool["name"]) || tool["inputSchema"] === undefined) {
        return tool;
    }
    return {
        ...tool,
        description: isText(tool["description"]) ? tool["description"] : tool["name"],
        inputSchema: grammarSafeSchema(tool["inputSchema"]),
    };
};

/** A `tools/list` result with every tool in it made grammar-safe; anything else is returned as it came. */
export const grammarSafeListing = (result: Json): Json => {
    const tools = isObject(result) ? result["tools"] : undefined;
    return isObject(result) && isList(tools) ? { ...result, tools: tools.map(safeTool) } : result;
};
