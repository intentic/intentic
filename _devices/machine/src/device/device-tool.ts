import { type McpTool, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { DEVICE_TOOLS, type DeviceToolName } from "@intentic/sandbox-contract/policy/devices/device-tools";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { z } from "zod";

/**
 * A tool of this machine: only a name with a row in the contract's catalogue compiles, and what the tool does to the world
 * is read off that row, so the daemon judges every call by what this machine serves.
 */
export const deviceTool = <Schema extends z.ZodType>(
    spec: Omit<Parameters<typeof tool<Schema, DeviceScopes>>[0], "name" | "effect"> & { readonly name: DeviceToolName },
): McpTool<DeviceScopes> => tool({ ...spec, effect: DEVICE_TOOLS[spec.name].effect });
