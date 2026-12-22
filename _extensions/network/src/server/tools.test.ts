import type { ToolCallContext } from "@intentic/extension-api";
import { projectedOutsideSubset } from "@intentic/extension-api/testing";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { type AddSourceSchema, SourceSchema } from "../wire.js";
import type { NetworkService } from "./service.js";
import type { NodeService } from "../node/node-service.js";
import { nodeToolsOf } from "../node/node-tools.js";
import { toolsOf } from "./tools.js";

// The agent's tools as tools/list shows them. An MCP client refuses a server's whole list over one tool whose input
// schema is not an object at its root, and the Messages API refuses a root oneOf/anyOf/allOf: on 2026-11-30 network_sources
// listed a bare `oneOf` (a z.discriminatedUnion) and every turn lost all six tools, reported only as "listing their tools
// failed: network".

const ROOT_UNIONS = [`oneOf`, `anyOf`, `allOf`] as const;
const context: ToolCallContext = { signal: new AbortController().signal };

const keysOf = (value: unknown): string[] => Object.keys(z.record(z.string(), z.unknown()).parse(value));

const toolNamed = (service: NetworkService, name: string) => {
    const tool = toolsOf(service).find((candidate) => candidate.name === name);
    if (tool === undefined) {
        throw new Error(`no tool ${name}`);
    }
    return tool;
};

test(`every tool's input is an object at its root, with no union over it`, () => {
    const tools = toolsOf(unstubbed<NetworkService>(`service`, {}));
    const roots = tools.map((tool) => ({ name: tool.name, type: tool.inputSchema[`type`], unions: ROOT_UNIONS.filter((key) => key in tool.inputSchema) }));
    expect(roots).toEqual(tools.map((tool) => ({ name: tool.name, type: `object`, unions: [] })));
    expect(tools.map((tool) => tool.name)).toEqual([`network_search`, `network_feed`, `network_item`, `network_sources`, `network_publish`, `network_curate`]);
});

test(`a field with a default is the model's to leave out`, () => {
    const service = unstubbed<NetworkService>(`service`, {});
    expect(toolNamed(service, `network_feed`).inputSchema[`required`]).toBeUndefined();
    expect(toolNamed(service, `network_search`).inputSchema[`required`]).toBeUndefined();
    expect(toolNamed(service, `network_item`).inputSchema[`required`]).toEqual([`id`]);
});

test(`network_sources lists every action's fields on one object, and each action still gets what it needs`, async () => {
    const calls: unknown[] = [];
    const service = unstubbed<NetworkService>(`service`, {
        addSource: async (input: z.input<typeof AddSourceSchema>) => {
            calls.push([`add`, input]);
            return SourceSchema.parse({ ...input, id: `src-1`, enabled: true, createdAt: 0, lastPollAt: null, nextPollAt: 0, failures: 0, lastError: null, etag: null, lastModified: null, icon: null });
        },
        removeSource: (id: string) => {
            calls.push([`remove`, id]);
        },
        enableSource: (id: string, enabled: boolean) => {
            calls.push([`enable`, id, enabled]);
        },
    });
    const sources = toolNamed(service, `network_sources`);
    expect(keysOf(sources.inputSchema[`properties`])).toEqual([`action`, `kind`, `address`, `label`, `schemaType`, `id`, `enabled`]);
    expect(sources.inputSchema[`required`]).toEqual([`action`]);

    expect(await sources.call({ action: `add`, kind: `rss`, address: `https://example.com/feed.xml` }, context)).toBe(
        `Added src-1 (rss https://example.com/feed.xml); read it with network_search { source: "src-1" }.`,
    );
    expect(await sources.call({ action: `remove`, id: `src-1` }, context)).toBe(`Removed src-1 and its items.`);
    expect(await sources.call({ action: `enable`, id: `src-1`, enabled: false }, context)).toBe(`src-1 is disabled.`);
    expect(calls).toEqual([
        [`add`, { kind: `rss`, address: `https://example.com/feed.xml`, label: ``, schemaType: `Article` }],
        [`remove`, `src-1`],
        [`enable`, `src-1`, false],
    ]);
    // What the flat schema leaves optional an action still needs: an add without its kind and address is refused (the
    // host answers a throw as a tool error the model reads) and reaches nothing.
    await expect(Promise.resolve(sources.call({ action: `add` }, context))).rejects.toThrow(`kind`);
    expect(calls).toHaveLength(3);
});

// A turn on a local model is listed these tools in the JSON Schema llama.cpp reads: a tool whose schema could not be
// held there would be listed as an object of any arguments, its parameters' names and types lost to the model.
test(`every tool, the node's too, is listed to a local model inside what llama.cpp reads`, () => {
    const tools = [...toolsOf(unstubbed<NetworkService>(`service`, {})), ...nodeToolsOf(unstubbed<NodeService>(`node`, {}))];
    expect(tools.length).toBeGreaterThan(6);
    expect(projectedOutsideSubset(tools)).toEqual([]);
});
