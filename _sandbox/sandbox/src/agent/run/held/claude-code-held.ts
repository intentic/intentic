import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJsonIfExists } from "@intentic/base/fs";
import { z } from "zod";
import { claudeCliPath, refreshClaudeSdk } from "../../../engines/claude-sdk.js";
import type { HeldEngine } from "./held-engine.js";
import { typeOf } from "./said-lines.js";
import { TakeoverLines, toldIn } from "./takeover-lines.js";

// Claude Code as an agent that outlives the daemon (held-engine.ts): the SDK's stream-json lines between its CLI and the SDK.

const PackageSchema = z.object({ name: z.string(), version: z.string() });

// Where the CLI is installed may move with the daemon's own release, so it is named by its package and version.
const claudeCodeNow = async (): Promise<string | undefined> => {
    // The engine store may have moved since the daemon last looked, and the turn about to start would find that out.
    await refreshClaudeSdk();
    const path = claudeCliPath();
    // a CLI that is not there fails the turn where it is started, in its own words.
    const binary = path === undefined ? undefined : await realpath(path).catch(() => undefined);
    if (binary === undefined) {
        return undefined;
    }
    const from = await readJsonIfExists(join(dirname(binary), "package.json"), PackageSchema).catch(() => undefined);
    return from === undefined ? binary : `${from.name}@${from.version}`;
};

// What a prune's CLI goes on from is a session the first one's logs know nothing of (harness/prune/context-prune.ts).
const PRUNED = '"name":"mcp__context__prune"';

export const CLAUDE_CODE_HELD: HeldEngine = {
    name: "Claude Code",
    now: claudeCodeNow,
    says: (line) => (typeOf(line) === "user" ? 1 : undefined),
    past: ({ input, output }) => {
        const told = toldIn(input);
        if (told.initialize === undefined || told.messages === 0) {
            return { not: "it had not been told its prompt yet" };
        }
        if (output.includes(PRUNED)) {
            return { not: "it had cleared its own context" };
        }
        return { steered: told.messages - 1, added: told.added, lines: (ports) => new TakeoverLines(told, ports) };
    },
};
