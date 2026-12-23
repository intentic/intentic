import { isCount, isFlag, isList, isNumber, isObject, isText, type Json, type JsonObject } from "./json.js";
import { carried, CONSTRAINTS, constraintsOf, holdsRef, isAny, isTypeName, TYPES, typesOf, unionOf, valuesOf } from "./schema-parts.js";

/* THE JSON SCHEMA A LOCAL MODEL'S SERVER CAN READ, AS A CHECK.

   llama.cpp holds a model to a tool's arguments by converting each tool's JSON Schema into a GBNF grammar, and so does
   everything that embeds it (Ollama, LM Studio, the sandbox's own llama-server). The converter reads a subset of JSON
   Schema, and ONE schema outside it fails the request for the whole tool set: `400 JSON schema conversion failed`.

   Two generations of it are in the field, both read here at ggml-org/llama.cpp, cited below as file:line:
   - OLD, every build before 2026-09-12, at acecd560~1: common/json-schema-to-grammar.cpp walks the JSON itself.
   - NEW, since then, at 7f6ead10: common/json-schema.cpp builds a typed tree, which json-schema-to-grammar.cpp converts.
   Both hand the grammar to src/llama-grammar.cpp, whose parser has limits of its own.

   What they refuse (the request fails):
   - a boolean where a schema goes: `false` in both (OLD :1084 "Unrecognized schema: false", NEW json-schema.cpp:251),
     `true` in OLD and in NEW until 2026-11-25. Zod writes a closed tuple as `items: false`, which is how four tools
     took a whole turn down. `additionalProperties` alone may be a boolean.
   - a schema with no `type` and no keyword that implies one, in OLD before 2026-03-06 (`{"description": "…"}` is
     "Unrecognized schema"); and `{}` there means an OBJECT, not anything (OLD :1075).
   - a `type` it does not know, an empty `type` array, `enum`, `anyOf` or `oneOf` (NEW json-schema.cpp:135, :271, :288,
     :347).
   - a `$ref` that is not `#/…` into the same document (NEW json-schema.cpp:116, OLD :871): zod's recursive `$ref: "#"`
     is one. And any key named `$ref`, a property of that name included: OLD looks for one in every object of the
     document and reads what it finds as a reference (:848).
   - a pattern it cannot parse (NEW json-schema-to-grammar.cpp:426), and before 2026-08-20 any pattern not anchored
     `^…$` or using a lookaround or a class escape such as `\d`, which is every pattern zod writes for a date.
   - `minItems`, `maxItems`, `minLength`, `maxLength` that are not non-negative integers (NEW json-schema.cpp:43),
     bounds that are not numbers (:55, so draft-04's `exclusiveMinimum: true`), a `format` that is not a string (:67,
     OLD :916).
   - a repetition past 2000 (llama-grammar.cpp:15 MAX_REPETITION_THRESHOLD, :724): `maxLength: 4096` on the builds of
     2025-11 to 2026-03, `minLength` past it on every build since.
   - a minimum above its maximum (`minItems: 5, maxItems: 2`): the grammar parser hangs or runs out of memory on it
     in the builds of 2025-12 to 2026-09 (measured), and refuses it since (llama-grammar.cpp:731).
   - nesting past 128 levels (common.h:34 COMMON_RECURSIVE_LIMIT, NEW json-schema.cpp:16).
   - an object of more than 256 optional properties, since 2026-10 (llama-grammar.cpp:1220, "grammar rules are chained
     more than 256 levels deep").
   - an object that names properties AND is open (`additionalProperties` true or a schema) once the names are long:
     "any key but these" is written as one group holding about two rules per byte of name, a group of more than 2000
     rules is refused (llama-grammar.cpp:566), and so is one name past 128 bytes (NEW json-schema-to-grammar.cpp:676).
     Measured: 33 names of 30 bytes convert, 34 do not.

   What a chat template refuses, before any grammar is made. A model's template renders the tools into the prompt,
   several walk each parameter's schema to do it, and llama.cpp's own template engine fails the whole request ("Unable
   to generate parser for this template") where Python's would have carried on. Measured on b11146 with each of the 70
   templates llama.cpp ships (models/templates):
   - a list of types (`type: ["string", "null"]`, which is how zod's JSON Schema says a nullable under the Claude Agent
     SDK) on a parameter or on the `additionalProperties` of one: the Hermes 2 Pro, Hermes 3 and Command R+ templates
     look the type up in a map ("Object key of unhashable type: Array").
   - `type: "null"` in the same places: the same templates take any type they do not know for a list and loop over it
     ("Expected iterable or object type in for loop: got String").
   - an array with no `items` key, so a tuple written as `prefixItems` too: the gpt-oss and Apertus templates read
     `param_spec['items']`, which for a missing key is the dictionary's own `items` method ("Function is not a bool
     value"). They walk nested objects and `oneOf` alternatives the same way.
   - a list under `items` (draft-07's tuple): the GigaChat 3 templates call `.get` on it.
   - a tool with no description, on the builds of 2025-12 (chat.cpp:382-384, "Failed to parse tools"), which the
     listing answers for (grammar-safe-schema.ts grammarSafeListing).
   Two templates fail on what no spelling avoids, so a model that ships one needs another template (`--chat-template`):
   Command R+'s reads `json_spec.items` and gets that method for ANY array parameter, and Seed-OSS's tests
   `param.type in (…)` and fails for any parameter that has no single type (a union, a nullable, any value).

   What the translator in front of it changes. A Claude Code turn reaches an OpenAI-compatible endpoint through
   CLIProxyAPI, which writes `properties: {}` into every object schema that names none (8.1.15,
   internal/translator/openai/claude/openai_claude_request.go:506). llama.cpp reads an object with `properties` and
   nothing said of other keys as closed, so "any object" arrives as "the empty object" (measured: `"{" space "}"` on
   every build) unless it says `additionalProperties: true` itself.

   What they accept and get wrong (the model can no longer write a valid call):
   - `allOf` of anything but objects becomes "the empty object" in OLD and in NEW until 2026-11-10 (OLD :971-1018).
   - `items` wins over `prefixItems` (OLD :1021, NEW json-schema.cpp:190), so a tuple with a rest schema is an array of
     the rest. With the templates above, that leaves one array every reader takes: `items`, as one schema.
   - `additionalProperties: {}` and `items: {}` mean "objects only" in OLD (the `{}` rule above).
   - what stands beside `anyOf`/`oneOf` is dropped (OLD :922, NEW json-schema.cpp:259), and `not` and `if` are not read
     at all, so `{"not": {}}` (zod's never) reads as anything.

   Measured means run: the converter and grammar parser of four builds (c05aa69f of 2025-12, acecd560~1, b11146,
   7f6ead10) were compiled and fed each construct above, then the projection of each. The b13665 the sandbox's image
   pins took the projection of 184 generated schemas (schema-fuzz.testing.ts), as a grammar and through Qwen3.5's
   template, and refused none (2026-12-23).

   `grammarUnsafe` is the subset both generations read the same way. grammar-safe-schema.ts projects a schema into it
   and is held to this check on every schema it returns, and the suites hold every tool the daemon serves to it. */

// What llama.cpp's grammar parser takes as a repetition count (src/llama-grammar.cpp:15).
export const LLAMACPP_REPETITION_THRESHOLD = 2000;

// How deep a schema may nest. llama.cpp stops at 128 levels of JSON, and a schema level is two of them (`properties`,
// then the name) under the four the request wraps a tool in.
export const DEPTH_LIMIT = 32;

// An integer bound at or past the int32 range says "any integer" (zod's `z.int()` writes ±(2^53−1) on every integer),
// costs the converter a sixteen-digit range rule, and overflowed its `int` before 2025-10.
export const INTEGER_BOUND = 2 ** 31 - 1;

// COMMON_RECURSIVE_LIMIT, as the trie of an open object's property names reads it: the bytes of one name.
export const NAME_LIMIT = 128;

// The bytes an open object's property names may come to together. The rule that excludes them holds two rules per
// byte less one per name, and 2000 is refused, so 1000 bytes of names that share no prefix is where it fails; names
// that share prefixes cost less, which this does not count.
const NAMES_LIMIT = 900;

// The optional properties one object may name. Each is a link in a chain of grammar rules, and a chain past 256 is
// refused when the grammar is loaded (llama-grammar.cpp:1220, since 2026-10; measured: 256 load, 257 do not). Long
// before that the conversion itself takes seconds.
export const OPTIONAL_LIMIT = 256;

const bytes = new TextEncoder();

/** Whether an object that names these properties can also be open, as llama.cpp writes "any key but these". */
export const namesStayOpen = (names: readonly string[]): boolean => {
    const sizes = names.map((name) => bytes.encode(name).length);
    return sizes.every((size) => size <= NAME_LIMIT) && sizes.reduce((sum, size) => sum + size, 0) <= NAMES_LIMIT;
};

// Where a finding is, and the list it joins.
interface Place {
    readonly at: string;
    readonly depth: number;
    readonly found: string[];
}

const kindOf = (value: Json): string => {
    if (isObject(value)) {
        return "an object";
    }
    return isList(value) ? "an array" : JSON.stringify(value);
};

const checkCounts = (node: JsonObject, low: string, high: string, place: Place): void => {
    const [min, max] = [node[low], node[high]];
    for (const [key, value] of [
        [low, min],
        [high, max],
    ] as const) {
        if (value !== undefined && !(isCount(value) && value <= LLAMACPP_REPETITION_THRESHOLD)) {
            // NEW json-schema.cpp:43 (get_count); llama-grammar.cpp:724-729 (the threshold).
            place.found.push(`${place.at}: ${key} must be an integer from 0 to ${LLAMACPP_REPETITION_THRESHOLD}`);
        }
    }
    if (isCount(min) && isCount(max) && min > max) {
        // llama-grammar.cpp:731 "incorrect number of repetitions".
        place.found.push(`${place.at}: ${low} is above ${high}`);
    }
};

const checkBounds = (node: JsonObject, integer: boolean, place: Place): void => {
    for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) {
        const value = node[key];
        if (value === undefined) {
            continue;
        }
        if (!isNumber(value)) {
            // NEW json-schema.cpp:55 (get_bound); OLD :1058 reads it with get<int64_t>().
            place.found.push(`${place.at}: ${key} must be a number`);
        } else if (integer && Math.abs(value) >= INTEGER_BOUND) {
            place.found.push(`${place.at}: ${key} is past the int32 range, which overflowed the converter's int before 2025-10`);
        }
    }
};

const checkObject = (node: JsonObject, place: Place): void => {
    const { properties, additionalProperties: additional, required } = node;
    if (properties !== undefined && !isObject(properties)) {
        // NEW json-schema.cpp:160.
        place.found.push(`${place.at}: properties must be an object`);
    }
    const named = isObject(properties) ? properties : {};
    for (const [name, child] of Object.entries(named)) {
        checkNode(child, { ...place, at: `${place.at}/properties/${name}`, depth: place.depth + 1 });
        if (name === "$ref") {
            // OLD :848.
            place.found.push(`${place.at}/properties: a property named $ref is read as a reference`);
        }
    }
    if (additional !== undefined && additional !== false && !namesStayOpen(Object.keys(named))) {
        // NEW json-schema-to-grammar.cpp:676; llama-grammar.cpp:566.
        place.found.push(`${place.at}/properties: names past ${NAME_LIMIT} bytes each or ${NAMES_LIMIT} together beside open additionalProperties`);
    }
    if (required !== undefined && !(isList(required) && required.every(isText))) {
        // OLD chat-auto-parser-generator.cpp:393 reads it as a set of strings, unguarded.
        place.found.push(`${place.at}: required must be an array of names`);
    }
    if (Object.keys(named).filter((name) => !(isList(required) && required.includes(name))).length > OPTIONAL_LIMIT) {
        place.found.push(`${place.at}/properties: more than ${OPTIONAL_LIMIT} optional properties`);
    }
    if (node["type"] === "object" && properties === undefined && additional === undefined) {
        // The translator's `properties: {}` (header).
        place.found.push(`${place.at}: an object that names no properties says additionalProperties`);
    }
    if (additional !== undefined && !isFlag(additional)) {
        // NEW json-schema.cpp:176; and `{}` here is "objects only" to OLD, which the type rule catches.
        checkNode(additional, { ...place, at: `${place.at}/additionalProperties`, depth: place.depth + 1 });
    }
};

const checkArray = (node: JsonObject, place: Place): void => {
    const { items } = node;
    if (isList(items)) {
        // Draft-07's tuple, which GigaChat's template is not rendered for (header).
        place.found.push(`${place.at}: items must be one schema, not a list of them`);
    } else if (items !== undefined) {
        checkNode(items, { ...place, at: `${place.at}/items`, depth: place.depth + 1 });
    }
    checkCounts(node, "minItems", "maxItems", place);
};

// The keywords no generation reads the same way, and any other key that could hold a schema or a `$ref`.
const checkKeys = (node: JsonObject, place: Place): void => {
    for (const [key, value] of Object.entries(node)) {
        if (key === "$ref" || key === "allOf" || key === "pattern" || key === "prefixItems") {
            // NEW json-schema.cpp:116; OLD :971-1018; NEW json-schema-to-grammar.cpp:426 and OLD's pattern errors;
            // positions are read only where no `items` stands (OLD :1021), which the gpt-oss template needs (header).
            place.found.push(`${place.at}: ${key} is not in the subset`);
        } else if (!CONSTRAINTS.has(key) && !carried(key, value)) {
            // OLD :842-905 walks every object for `$ref`, and no generation reads a subschema under another keyword.
            place.found.push(`${place.at}: ${key} holds a schema or a $ref the converter does not read`);
        }
    }
    if (node["type"] !== undefined && !isTypeName(node["type"])) {
        // NEW json-schema.cpp:271, :297, :347; a list of types is the Hermes tool template's (header).
        place.found.push(`${place.at}: type must be one of ${TYPES.join(", ")}`);
    }
    if (node["format"] !== undefined && !isText(node["format"])) {
        // NEW json-schema.cpp:67; OLD :916 reads it on every schema, whatever else the schema is.
        place.found.push(`${place.at}: format must be a string`);
    }
};

// Where a schema stands: alone, as an alternative of a union, or as one of "any value" (an alternative per type).
type Standing = "alone" | "alternative" | "any";

// What the chat templates that walk a parameter need of its `type`, whatever else the schema holds (header).
const checkRendered = (node: JsonObject, place: Place, standing: Standing): void => {
    if (node["type"] === "null" && standing === "alone") {
        // The Hermes and Command R+ templates.
        place.found.push(`${place.at}: type null stands only on an alternative of a union`);
    }
    // "Any value" names an array of anything by its type alone, or it would never end.
    if (node["type"] === "array" && !isObject(node["items"]) && !(standing === "any" && Object.keys(node).length === 1)) {
        // The gpt-oss and Apertus templates.
        place.found.push(`${place.at}: an array names its items, as one schema`);
    }
};

// A union's alternatives are read and what stands beside them is dropped (OLD :922, NEW json-schema.cpp:259).
const checkUnion = (node: JsonObject, key: string, alternatives: readonly Json[], place: Place): void => {
    if (alternatives.length === 0) {
        // NEW json-schema.cpp:135.
        place.found.push(`${place.at}: ${key} must not be empty`);
    }
    const beside = Object.keys(constraintsOf(node)).filter((sibling) => sibling !== key && sibling !== "type");
    if (beside.length > 0) {
        place.found.push(`${place.at}: ${beside.join(", ")} beside ${key} would be dropped`);
    }
    const standing = isAny(node) ? "any" : "alternative";
    alternatives.forEach((alternative, index) =>
        checkNode(alternative, { ...place, at: `${place.at}/${key}/${index}`, depth: place.depth + 1 }, standing),
    );
};

const checkValues = (values: readonly Json[], place: Place): void => {
    if (values.length === 0) {
        // NEW json-schema.cpp:288.
        place.found.push(`${place.at}: enum must not be empty`);
    }
    if (values.some(holdsRef)) {
        place.found.push(`${place.at}: an enumerated value holds $ref`);
    }
};

const checkTyped = (node: JsonObject, place: Place): void => {
    const types = typesOf(node);
    if (node["enum"] !== undefined) {
        place.found.push(`${place.at}: enum must be an array`);
    }
    if (types === undefined) {
        // OLD before 2026-03-06 refuses it, and reads `{}` as an object (:1075).
        place.found.push(`${place.at}: a schema must name its type`);
        return;
    }
    checkObject(node, place);
    checkArray(node, place);
    checkCounts(node, "minLength", "maxLength", place);
    checkBounds(node, types.includes("integer"), place);
};

const checkNode = (node: Json, place: Place, standing: Standing = "alone"): void => {
    if (!isObject(node)) {
        // NEW json-schema.cpp:247-255; OLD :1084.
        place.found.push(`${place.at}: a schema must be an object, not ${kindOf(node)}`);
        return;
    }
    if (place.depth > DEPTH_LIMIT) {
        // NEW json-schema.cpp:16, common.h:34.
        place.found.push(`${place.at}: nested more than ${DEPTH_LIMIT} levels`);
        return;
    }
    checkKeys(node, place);
    checkRendered(node, place, standing);
    const union = unionOf(node);
    const values = valuesOf(node);
    if (union !== undefined) {
        checkUnion(node, union.key, union.alternatives, place);
    } else if (values === undefined) {
        checkTyped(node, place);
    } else {
        checkValues(values, place);
    }
};

/**
 * Why llama.cpp's grammar converter would refuse or misread this tool input schema, one sentence per place; empty when
 * every generation reads it. The subset, and the lines of llama.cpp it comes from, are at the top of this file.
 */
export const grammarUnsafe = (schema: Json): string[] => {
    const found: string[] = [];
    checkNode(schema, { at: "#", depth: 0, found });
    if (isObject(schema) && (schema["type"] !== "object" || unionOf(schema) !== undefined || valuesOf(schema) !== undefined)) {
        // A chat-completions tool's `parameters` are one object of properties: what every chat template renders, and
        // all that a reader with a struct for it keeps (Ollama's tool parameters hold a type, properties and required).
        found.push(`#: a tool's arguments are one object of properties`);
    }
    return found;
};
