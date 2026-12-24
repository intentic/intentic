import { memoryBlocks, account, input, repository } from "./blocks-slice.testing.js";
import type { Blocks } from "./blocks-service.js";
import { createBlocksServer } from "./blocks-tools.js";

// The tool through the SDK server's own registry, so a renamed one fails here. `_registeredTools` is private to
// McpServer, hence the cast.
const flag = async (blocks: Blocks, conversationId: string, args: Record<string, unknown> = {}): Promise<{ readonly text: string; readonly isError: boolean }> => {
    const registry = createBlocksServer({ blocks, conversationId }).instance as unknown as {
        _registeredTools: Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>;
    };
    // SAFETY: the handler answers an MCP tool result, one text part here.
    const result = (await registry["_registeredTools"]["flag"]?.handler(args, {})) as { content: { text: string }[]; isError?: boolean };
    return { text: result.content.map(({ text }) => text).join("\n"), isError: result.isError === true };
};

const mallory = account(66, { shown: "mallory" });
const onPull = async (blocks: Blocks, conversationId = "for-9") => {
    await blocks.arrive(input("9", [mallory, account(1, { shown: "ada", trusted: "writes to acme/web" }), repository]));
    await blocks.taken(["9"], conversationId);
};

test("called with nothing it lists what the conversation came in as, less whoever works here", async () => {
    const blocks = memoryBlocks();
    await onPull(blocks);
    const { text } = await flag(blocks, "for-9");
    expect(text).toContain("github.account=66  (GitHub account mallory)");
    expect(text).toContain("github.repository=acme/web");
    expect(text).not.toContain("ada");
    expect((await flag(blocks, "another")).text).toContain("Nothing here can be flagged");
});

test("a flag names the block, its end and the way to take it back, and the next input is stopped", async () => {
    const blocks = memoryBlocks();
    await onPull(blocks);
    const { text, isError } = await flag(blocks, "for-9", { parameter: "github.account=66", kind: "spam", why: "Only links." });
    expect(isError).toBe(false);
    const [block] = await blocks.list();
    expect(text).toContain(`Blocked as ${block?.id}: GitHub account mallory, until `);
    expect(text).toContain(`\`blocks lift ${block?.id}\``);
    expect(await blocks.arrive(input("10", [mallory, repository]))).toMatchObject({ id: block?.id });
    expect((await flag(blocks, "for-9", { parameter: "github.account=66", kind: "spam", why: "Only links." })).text).toStartWith("Blocked already");
});

test("a value the conversation did not come in as, a place alone and somebody who works here are refused in words", async () => {
    const blocks = memoryBlocks();
    await onPull(blocks);
    for (const parameter of ["github.account=77", "github.repository=acme/web", "github.account=1"]) {
        const { text, isError } = await flag(blocks, "for-9", { parameter, kind: "harmful", why: "x" });
        expect({ parameter, isError }).toEqual({ parameter, isError: true });
        expect(text).toStartWith("Not flagged. ");
    }
    expect(await blocks.list()).toEqual([]);
});

test("a flag without its kind, its reason or a readable value says what one takes and changes nothing", async () => {
    const blocks = memoryBlocks();
    await onPull(blocks);
    for (const args of [{ parameter: "github.account=66" }, { parameter: "github.account=66", kind: "spam", why: "  " }, { parameter: "mallory", kind: "spam", why: "x" }]) {
        expect(await flag(blocks, "for-9", args)).toMatchObject({ isError: true, text: expect.stringContaining("github.account=66") });
    }
    expect(await blocks.list()).toEqual([]);
});
