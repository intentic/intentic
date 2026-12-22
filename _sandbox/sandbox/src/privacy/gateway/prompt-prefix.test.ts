import { type BlockSite, promptPrefixOf, sharedBlocks } from "./prompt-prefix.js";
import { isRecord, type Json, type JsonObject } from "./protocols/walk.js";

// A request read off its bytes against the same request read off its parsed values: the plain reading of the rule (each
// block without its breakpoints, compared as a value) is written out here, and the two must agree on every pair of a
// few hundred conversations grown, rewritten and re-marked at random.

const BILLING = "x-anthropic-billing-header:";

const without = (block: Json): Json => {
    if (!isRecord(block)) {
        return block;
    }
    const { cache_control: _breakpoint, ...rest } = block;
    return rest;
};

const listOf = (value: Json | undefined): readonly Json[] => (Array.isArray(value) ? value : []);

const withContent = (value: Json, read: (block: Json) => Json): Json =>
    isRecord(value) && Array.isArray(value["content"]) ? { ...value, content: listOf(value["content"]).map(read) } : value;

const plainBlocks = (body: JsonObject): string[] => {
    const system = typeof body["system"] === "string" ? [body["system"]] : listOf(body["system"]);
    return [
        listOf(body["tools"]).map(without),
        ...system.map((block) => (isRecord(block) && String(block["text"]).startsWith(BILLING) ? BILLING : without(block))),
        [body["tool_choice"] ?? null, body["thinking"] ?? null],
        ...listOf(body["messages"]).map((message) => withContent(message, (block) => withContent(without(block), without))),
    ].map((block) => JSON.stringify(block));
};

const plainlyShared = (left: readonly string[], right: readonly string[]): number => {
    const differs = left.findIndex((block, at) => block !== right[at]);
    return differs === -1 ? Math.min(left.length, right.length) : differs;
};

// Numbers that are the same on every run (mulberry32).
const seeded = (seed: number) => {
    let state = seed;
    return (below: number): number => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
        return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
    };
};

const TEXTS = ["", "ok", 'a "quoted" word', "back\\slash \\\\", "line\nline\ttab", "zażółć 🙂 ]}", '{"cache_control":{"ttl":"1h"},', "\u0007", "x".repeat(300), `${"y".repeat(255)}\\"`, `${"z".repeat(256)}"\\\\" end`];

const requestFrom = (next: (below: number) => number): (() => JsonObject) => {
    const text = (): string => TEXTS[next(TEXTS.length)] ?? "";
    const marked = (block: JsonObject): JsonObject => {
        const breakpoint = next(4) === 0 ? { type: "ephemeral", ...(next(3) === 0 ? { ttl: "1h" } : {}) } : undefined;
        if (breakpoint === undefined) {
            return block;
        }
        return next(2) === 0 ? { ...block, cache_control: breakpoint } : { cache_control: breakpoint, ...block };
    };
    const inner = (): Json => marked({ type: "text", text: text() });
    const content = (): Json => {
        switch (next(5)) {
            case 0:
                return marked({ type: "tool_result", tool_use_id: `t${next(3)}`, content: Array.from({ length: next(3) }, inner), is_error: next(2) === 0 });
            case 1:
                // A tool's own argument that carries the breakpoint's name is content, and counts.
                return { type: "tool_use", id: `t${next(3)}`, name: "Edit", input: { cache_control: { n: next(3) }, content: [{ cache_control: next(3) }], at: -1.5e3 } };
            case 2:
                return marked({ type: "tool_result", tool_use_id: "t", content: text() });
            case 3:
                return {};
            default:
                return marked({ type: "text", text: text() });
        }
    };
    const message = (at: number): Json => ({
        role: at % 2 === 0 ? "user" : "assistant",
        content: next(4) === 0 ? text() : Array.from({ length: next(4) }, content),
    });
    const tool = (at: number): Json => marked({ name: `tool${at}`, input_schema: { type: "object", properties: { cache_control: { type: "string" } } } });
    const system = (): Json => {
        const kind = next(5);
        return kind === 0 ? text() : [{ type: "text", text: `${BILLING} ${next(1000)}` }, ...Array.from({ length: kind - 1 }, () => marked({ type: "text", text: text() }))];
    };
    return () => ({
        model: "claude-opus-5",
        ...(next(2) === 0 ? { messages: Array.from({ length: next(6) }, (_, at) => message(at)) } : {}),
        ...(next(3) === 0 ? {} : { system: system() }),
        ...(next(3) === 0 ? {} : { tools: Array.from({ length: next(4) }, (_, at) => tool(at)) }),
        ...(next(3) === 0 ? { tool_choice: next(2) === 0 ? null : { type: "auto" } } : {}),
        ...(next(3) === 0 ? { thinking: { type: "enabled", budget_tokens: next(2) } } : {}),
        metadata: { user_id: "someone" },
        stream: true,
        messages: Array.from({ length: next(6) }, (_, at) => message(at)),
    });
};

const read = (body: JsonObject, spaced: boolean) => {
    const prefix = promptPrefixOf(new TextEncoder().encode(spaced ? JSON.stringify(body, null, 2) : JSON.stringify(body)));
    if (prefix === undefined) {
        throw new Error("not read as a Messages request");
    }
    return prefix;
};

const oneHour = (body: JsonObject): boolean => {
    const system = listOf(body["system"]);
    const blocks = listOf(body["messages"]).flatMap((message) => (isRecord(message) ? listOf(message["content"]) : []));
    const inside = blocks.flatMap((block) => (isRecord(block) ? listOf(block["content"]) : []));
    return [...listOf(body["tools"]), ...system, ...blocks, ...inside].some(
        (block) => isRecord(block) && isRecord(block["cache_control"]) && block["cache_control"]["ttl"] === "1h",
    );
};

test("a request read off its bytes shares, counts and names the blocks a plain reading of its values does", () => {
    let compared = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
        const build = requestFrom(seeded(seed));
        const earlier = build();
        // The next request: one more message, one block rewritten or the breakpoints moved, or another altogether.
        const other = build();
        const followUp: JsonObject =
            seed % 3 === 0 ? other : { ...earlier, ...(seed % 3 === 1 ? { system: other["system"] ?? [] } : {}), messages: [...listOf(earlier["messages"]), ...listOf(other["messages"])] };
        const remarked: JsonObject = JSON.parse(JSON.stringify(earlier).replaceAll(/,"cache_control":\{"type":"ephemeral"(,"ttl":"1h")?\}/gu, ""));
        for (const next of [followUp, remarked, earlier]) {
            const spaced = seed % 5 === 0;
            const left = read(earlier, spaced);
            const right = read(next, spaced);
            const blocks = plainBlocks(next);
            expect(right.blocks).toBe(blocks.length);
            expect(right.tools).toBe(listOf(next["tools"]).length);
            expect(right.ttlMs).toBe(oneHour(next) ? 3_600_000 : 300_000);
            expect(sharedBlocks(left.boundaries, right.boundaries)).toBe(plainlyShared(plainBlocks(earlier), blocks));
            const first = [plainBlocks(earlier), blocks].map((all, at) => all[(at === 0 ? left : right).systemBlocks + 2]);
            expect(Buffer.from(left.opening ?? []).equals(Buffer.from(right.opening ?? []))).toBe(first[0] === first[1]);
            compared += 1;
        }
    }
    expect(compared).toBe(1_200);
});

test("the block a reading names carries its place, role and kinds of content, and nothing of what it says", () => {
    const prefix = read(
        {
            model: "m",
            messages: [
                { role: "user", content: "secret" },
                { role: "assistant", content: [{ type: "text", text: "secret" }, { type: "tool_use", input: {} }, { type: "text", text: "secret" }] },
            ],
            system: "secret",
        },
        false,
    );
    const sites: readonly BlockSite[] = [0, 1, 2, 3, 4].map((at) => prefix.siteOf(at));

    expect(sites).toEqual([
        { kind: "tools" },
        { kind: "system", index: 0 },
        { kind: "settings" },
        { kind: "message", index: 0, role: "user", types: ["text"] },
        { kind: "message", index: 1, role: "assistant", types: ["text", "tool_use"] },
    ]);
});

test("bytes that are not JSON are refused, and JSON that is no Messages request reads as none", () => {
    const of = (text: string) => promptPrefixOf(new TextEncoder().encode(text));

    expect(() => of('{"messages":[{"role":"user"')).toThrow("not JSON");
    expect(() => of('{"messages":[] "model":"m"}')).toThrow("not JSON");
    expect(() => of('{"messages":[],"model":}')).toThrow("not JSON");
    expect(of('{"messages":"none"}')).toBeUndefined();
    expect(of("[]")).toBeUndefined();
    expect(of("")).toBeUndefined();
});
