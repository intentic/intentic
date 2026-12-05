import type { McpSdkServerConfigWithInstance, McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { isObject } from "@intentic/sandbox-contract/protocol/tool-schemas/json";
import type { ToolSchemaDialect } from "@intentic/sandbox-contract/protocol/tool-schemas/tool-schema-dialect";
import { builtListingIn } from "./listing-dialect.js";

/* THE CLAUDE CODE LOOP'S IN-PROCESS SERVERS, LISTED IN THE TURN'S DIALECT.

   Every other server a turn reaches answers through the daemon's MCP door, which writes its `tools/list` in the turn's
   dialect (listing-dialect.ts). The Claude Code loop also holds servers as live objects (`ui`, `terminal`, `code`,
   the daemon's own tool servers): the SDK connects each to the CLI over a transport of its own, and nothing of theirs
   passes the door. So for a turn whose dialect is not as published, each is handed to the SDK behind a `connect` that
   writes what the server sends in the dialect. */

type Connect = McpSdkServerConfigWithInstance["instance"]["connect"];
type Sent = Parameters<Parameters<Connect>[0]["send"]>[0];

// One message a server sends the CLI. The request it answers is not seen from here, so a listing is known by what it
// is: a result that holds `tools`, each a tool with an input schema. Any other message is sent as it came, unread.
const sentIn = (dialect: ToolSchemaDialect, message: Sent): Sent => {
    if (!("result" in message) || !Array.isArray(message.result["tools"])) {
        return message;
    }
    const listed = builtListingIn(dialect, message.result);
    return isObject(listed) ? { ...message, result: listed } : message;
};

// The SDK keeps the transport it hands to `connect` and delivers the CLI's messages through it, so the server's answers
// are changed on that same transport rather than on one put in its place. The server itself is not touched, so the
// same instance mounted on another turn lists as published.
const served = (dialect: ToolSchemaDialect, config: McpSdkServerConfigWithInstance): McpSdkServerConfigWithInstance => {
    const connect: Connect = async (transport) => {
        const send = transport.send.bind(transport);
        transport.send = async (message, options) => send(sentIn(dialect, message), options);
        await config.instance.connect(transport);
    };
    // The server as it is, read through to, with this `connect` in front of its own.
    const instance: McpSdkServerConfigWithInstance["instance"] = Object.create(config.instance, { connect: { value: connect } });
    return { ...config, instance };
};

/**
 * A Claude turn's MCP servers with the in-process ones listing in the turn's dialect. The servers reached over HTTP are
 * left alone (the door answers for them), and so is every server of a turn that takes schemas as published.
 */
export const serversIn = (dialect: ToolSchemaDialect | undefined, servers: Record<string, McpServerConfig>): Record<string, McpServerConfig> => {
    if (dialect === undefined || dialect === "as-is") {
        return servers;
    }
    return Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, config.type === "sdk" ? served(dialect, config) : config]));
};
