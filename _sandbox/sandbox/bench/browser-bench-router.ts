import { createServer, type Server } from "node:http";
import { z } from "zod";
import { estimateTokens } from "@intentic/base/format";
import type { RpcMessage } from "../src/agent/tools/turn-mounts.js";
import { browserOutputDir } from "../src/browser/cast/browser-artifacts.js";
import { type BrowserRouter, createBrowserRouter } from "../src/browser/tools/browser-router.js";
import { ANONYMOUS_BROWSER_SERVER, browserToolSchemas, prepareBrowserOwner } from "../src/browser/tools/browser-tools.js";
import { imageSize, imageTokensOf } from "./browser-corpus.js";

// The sandbox's credential-free browser (`web`) as a turn gets it, stood up in this process the way its integration test
// does (browser-software.integration.test.ts): the real router in front of the real @playwright/mcp backend, so a
// bench measures the answers an agent reads, sandbox notes and target repair included. The cost runner calls it
// directly; the agent bench serves it over HTTP, as the daemon's MCP door does.

/** One tool answer as the model would read it. */
export interface RoutedAnswer {
    readonly text: string;
    readonly isError: boolean;
    readonly chars: number;
    readonly images: number;
    // Estimated tokens: the text's, plus each image at what the API bills for its size.
    readonly tokens: number;
    readonly ms: number;
}

export interface BenchBrowser {
    readonly router: BrowserRouter;
    readonly tools: () => Promise<readonly string[]>;
    readonly call: (tool: string, args: Readonly<Record<string, z.core.util.JSONType>>) => Promise<RoutedAnswer>;
    readonly close: () => void;
}

const AnswerSchema = z.object({
    content: z.array(z.looseObject({ type: z.string(), text: z.string().optional(), data: z.string().optional() })),
    isError: z.boolean().optional(),
});
const ToolListSchema = z.object({ tools: z.array(z.looseObject({ name: z.string() })) });

const answerOf = (message: RpcMessage | undefined, ms: number): RoutedAnswer => {
    const parsed = AnswerSchema.safeParse(message?.result);
    if (!parsed.success) {
        const text = JSON.stringify(message?.error ?? message?.result ?? "no answer");
        return { text, isError: true, chars: text.length, images: 0, tokens: estimateTokens(text), ms };
    }
    const text = parsed.data.content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join("\n");
    const images = parsed.data.content.filter((block) => block.type === "image");
    const imageTokens = images.reduce((sum, block) => {
        const size = block.data === undefined ? undefined : imageSize(block.data);
        return sum + (size === undefined ? 0 : imageTokensOf(size.width, size.height));
    }, 0);
    return { text, isError: parsed.data.isError === true, chars: text.length, images: images.length, tokens: estimateTokens(text) + imageTokens, ms };
};

/** The `web` browser's router over a workspace root (its files go under the root's browser output directory). */
export const startBenchBrowser = async (root: string): Promise<BenchBrowser> => {
    const router = createBrowserRouter(
        { accounts: {}, owners: { [ANONYMOUS_BROWSER_SERVER]: { port: 0 } }, soleOwner: ANONYMOUS_BROWSER_SERVER, backendEnv: {} },
        { toolSchemas: browserToolSchemas, prepare: (owner) => prepareBrowserOwner([], root, owner, 0), outputDir: browserOutputDir(root) },
    );
    await router.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "browser-bench", version: "1" } } });
    let id = 0;
    return {
        router,
        tools: async () => ToolListSchema.parse((await router.handle({ jsonrpc: "2.0", id: "list", method: "tools/list" }))?.result).tools.map((tool) => tool.name),
        call: async (tool, args) => {
            id += 1;
            const started = Date.now();
            const answer = await router.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } });
            return answerOf(answer, Date.now() - started);
        },
        close: () => router.close(),
    };
};

/** A router served as Streamable HTTP with plain JSON answers, as the daemon's MCP door serves it (turn-mounts.routes.ts). */
export const serveRouter = async (router: BrowserRouter): Promise<{ readonly url: string; readonly close: () => Promise<void> }> => {
    const server: Server = createServer((request, response) => {
        if (request.method !== "POST") {
            response.writeHead(request.method === "DELETE" ? 204 : 405).end();
            return;
        }
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            // SAFETY: the client is the agent's own MCP client, speaking JSON-RPC 2.0; a batch is an array of messages.
            const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RpcMessage | RpcMessage[];
            const messages = Array.isArray(payload) ? payload : [payload];
            void Promise.all(messages.map((message) => router.handle(message))).then((answers) => {
                const answered = answers.filter((answer) => answer !== undefined);
                if (answered.length === 0) {
                    response.writeHead(202).end();
                    return;
                }
                response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(payload) ? answered : answered[0]));
            });
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = z.object({ port: z.number() }).parse(server.address());
    return { url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};
