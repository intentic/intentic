import { unstubbed } from "@intentic/testing";
import type { CapabilityCtx } from "../capability.js";
import { mcpHandler } from "./mcp.handler.js";

// What an MCP server's card says about its address. The key in it is invented.

const URL_KEY = "adr-7Hd2Kf9Lp4Vs8Gj";
const config = { url: `https://mcp.example.com/mcp?tools=web&key=${URL_KEY}` };

test("a key in the address is in neither what the list tells the browser nor what saving it logs", async () => {
    expect(mcpHandler.echo(config, new Map())).toEqual({ url: "https://mcp.example.com/mcp?tools=web", hasToken: false });
    // Asked with the address as stored, since the server refuses it without its key.
    const asked: string[] = [];
    const ctx = unstubbed<CapabilityCtx>("ctx", {
        mcpSignIns: unstubbed("mcpSignIns", {
            check: async (url: string) => {
                asked.push(url);
                return { auth: "open" as const };
            },
        }),
    });
    const said: unknown[] = [];
    for await (const frame of mcpHandler.apply(ctx, "search", config)) {
        said.push(frame);
    }
    expect(asked).toEqual([config.url]);
    expect(said).toEqual([{ kind: "log", message: "Registered MCP server https://mcp.example.com/mcp?tools=web, the agent can call it next turn." }]);
});
