import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import type { InstalledExtension } from "./installed-extensions.js";

/** Warns of a plugin's `.mcp.json`, deprecated for `contributes.tools`: said once per extension per daemon, at load. */
export const pluginMcpWarning = (logger: Pick<Logger, "warn">): ((extension: InstalledExtension) => Promise<void>) => {
    const warned = new Set<string>();
    return async (extension) => {
        const agent = extension.manifest.contributes?.agent;
        if (agent === undefined || warned.has(extension.id)) {
            return;
        }
        const declared = join(agent.path === undefined ? extension.dir : join(extension.dir, agent.path), ".mcp.json");
        if (await access(declared).then(() => true, () => false)) {
            warned.add(extension.id);
            logger.warn(
                { extension: extension.id, file: declared },
                "extension ships MCP servers in its agent plugin's .mcp.json, which only Claude Code turns read and is deprecated: declare contributes.tools instead",
            );
        }
    };
};
