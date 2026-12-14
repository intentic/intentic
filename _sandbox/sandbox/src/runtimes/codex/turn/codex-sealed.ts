import type { JsonValue } from "../codex-app-server.js";

// A sealed request (agent-request.ts `policy.sealed`): the prompt and the images it was handed are everything the model
// reads, so every tool of Codex's own is off, its shell, image viewer, question tool, hosted search, apps, plugins,
// browsers and subagents among them, and no MCP server is projected. Its picture tool stays on only for a request that
// asked for a picture (`policy.drawing`, the `images` tool's), which is the whole of what that request may do. A patch
// has no switch of its own; the read-only sandbox and the `never` approval policy refuse it without a card
// (codex-agent.ts threadOptions).
export const sealedConfig = (drawing: boolean) =>
    ({
        "features.shell_tool": false,
        "features.view_image": false,
        "features.multi_agent": false,
        "features.apps": false,
        "features.plugins": false,
        "features.browser_use": false,
        "features.computer_use": false,
        "features.in_app_browser": false,
        "features.image_generation": drawing,
        "tools.experimental_request_user_input.enabled": false,
        web_search: "disabled",
    }) as const satisfies Readonly<Record<string, JsonValue>>;
