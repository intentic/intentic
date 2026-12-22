import { compactAnthropicTools } from "./anthropic-tools.js";
import type { Json } from "./walk.js";

// What leaves an Anthropic request's tool list: each schema's root dialect line, and nothing else, not a byte.

const DIALECT = "https://json-schema.org/draft/2020-12/schema";
const LINE = `"$schema":"${DIALECT}"`;
const tool = (name: string, schema: Json): Json => ({ name, description: `${name} things`, input_schema: schema });

const sent = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const compacted = (text: string): string => new TextDecoder().decode(compactAnthropicTools(sent(text)));

test("each tool's root dialect line goes, wherever in the schema it stands, and every other byte stays", () => {
    const body = JSON.stringify({
        model: "claude-opus-5",
        messages: [{ role: "user", content: `zażółć "quoted" \\ and ${LINE}` }],
        tools: [
            tool("open", { $schema: DIALECT, type: "object", properties: { url: { type: "string" } }, required: ["url"] }),
            { name: "Bash", input_schema: { type: "object", properties: { command: { type: "string" } } }, cache_control: { type: "ephemeral" } },
            tool("click", { type: "object", $schema: DIALECT, properties: {} }),
            tool("shut", { type: "object", $schema: DIALECT }),
            tool("bare", { $schema: DIALECT }),
        ],
        max_tokens: 1,
    });

    expect(compacted(body)).toBe(body.replaceAll(`${LINE},"`, '"').replaceAll(`,${LINE}}`, "}").replaceAll(`{${LINE}}`, "{}"));
    expect(JSON.parse(compacted(body)).messages).toEqual(JSON.parse(body).messages);
});

test("a request laid out with spaces keeps its layout", () => {
    const body = '{ "tools" : [ { "input_schema" : { "$schema" : "d" , "type" : "object" } } , { "input_schema": { "type": "object" , "$schema" : "d" } } ] }';

    expect(compacted(body)).toBe('{ "tools" : [ { "input_schema" : { "type" : "object" } } , { "input_schema": { "type": "object" } } ] }');
});

test("a parameter that happens to be called $schema is a parameter, and stays", () => {
    const body = sent(JSON.stringify({ tools: [tool("validate", { type: "object", properties: { $schema: { type: "string" }, document: { type: "object" } } })] }));

    expect(compactAnthropicTools(body)).toBe(body);
});

test("a body with no tools, none carrying the line, or that is not JSON is returned as it came", () => {
    const line = `{"input_schema":{${LINE}}}`;
    for (const text of [
        '{"model":"m","messages":[{"role":"user","content":"hi"}]}',
        JSON.stringify({ tools: [tool("open", { type: "object" })] }),
        `{"tools":[${line}`,
        `{"tools":[${line} ${line}]}`,
        `{"tools":[,${line}]}`,
        `{"tools" ${line}}`,
        `[${line}]`,
        `"$schema"`,
        '{"tools":[{"input_schema":{"$schema":"unended}}]}',
        `{"tools":{"a":${line}}}`,
        `{"tools":["$schema",3,null,{"input_schema":"$schema"}]}`,
        "",
    ]) {
        const body = sent(text);
        expect(compactAnthropicTools(body)).toBe(body);
    }
});
