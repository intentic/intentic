import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";

/** What a spawned child's roster row is told as the child moves (subagents.ts noteSpawnedChild). */
export type SpawnedChildMove =
    | {
          // `paused` is one whose turn ended on a wall the sandbox re-runs it past by itself, still live since its report
          // is still to come.
          readonly status?: "running" | "blocked" | "paused";
          // On `blocked` or `paused`, what it waits on; unset source so the real report replaces it later.
          readonly summary?: string;
          // On `paused`, what its parent reads of it, and the wall its turn stopped at alone.
          readonly error?: string;
          readonly wall?: string;
          readonly lastTool?: string;
          readonly toolUses?: number;
          readonly tokens?: number;
      }
    // A child queued before its turn starts: why, in its parent's words and as its row draws it.
    | { readonly status: "pending"; readonly summary: string; readonly waits: SubagentWait };
