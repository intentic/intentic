import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexModelList } from "./codex-model-list.js";

/* The Codex CLI's own `model/list`, over a real spawned process: what the runtime says about its models is what the picker offers. */

// One row of app-server's answer, shaped as the CLI really publishes it (codex-cli 0.155.1).
const row = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    model: id,
    displayName: id.toUpperCase(),
    description: `${id} is here`,
    hidden: false,
    isDefault: false,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [
        { reasoningEffort: "low", description: "Fast responses with lighter reasoning" },
        { reasoningEffort: "xhigh", description: "Extra high reasoning depth for complex problems" },
    ],
    ...extra,
});

// An app-server that answers model/list once and then waits: the same handshake the real one takes, so the reader is
// exercised over a pipe rather than a stub.
const fakeCodex = async (answer: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "codex-model-list-"));
    const binary = join(dir, "codex");
    await writeFile(
        binary,
        `#!/usr/bin/env node
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.method === "initialize") {
        process.stdout.write(JSON.stringify({ id: message.id, result: { codexHome: process.env.CODEX_HOME } }) + "\\n");
    }
    if (message.method === "model/list") {
        process.stdout.write(${JSON.stringify(answer)}.replace("<id>", String(message.id)) + "\\n");
    }
});
`,
        { mode: 0o755 },
    );
    return binary;
};

const answering = (result: unknown): string => JSON.stringify({ id: "<id>", result }).replace(`"<id>"`, "<id>");

const listed = async (binary: string | undefined) => codexModelList("/codex-home", async () => binary)();

test("publishes every rung the runtime names, in its order, with Codex's own default leading the catalog", async () => {
    const binary = await fakeCodex(
        answering({
            data: [
                // JSON allows U+2028 and U+2029 raw inside a string and Codex leaves them raw; a reader that breaks lines
                // there handed JSON.parse half a record.
                row("gpt-5.6-luna", { description: "fast\u2028and\u2029light" }),
                row("gpt-6-astra", {
                    isDefault: true,
                    supportedReasoningEfforts: [
                        { reasoningEffort: "low" },
                        // A rung no build of Intentic has seen yet still reaches the picker.
                        { reasoningEffort: "hyper" },
                        { description: "a rung with no name at all" },
                    ],
                    // As codex-cli 0.162 publishes its fast tier: by id, which it names Fast, and the older speed list.
                    serviceTiers: [{ id: "priority", name: "Fast", description: "1.5x speed" }],
                    additionalSpeedTiers: ["fast"],
                }),
                row("gpt-5.5", { additionalSpeedTiers: ["fast"], description: undefined }),
                row("codex-auto-review", { hidden: true }),
                // No display name, no description, no scale: an id alone is still a model, and an empty scale leaves the
                // picker's own floor to answer rather than drawing a ladder with no rungs.
                { id: "gpt-5.4-mini", supportedReasoningEfforts: [], serviceTiers: [] },
            ],
            nextCursor: null,
        }),
    );

    expect(await listed(binary)).toEqual([
        { id: "gpt-6-astra", label: "GPT-6-ASTRA", efforts: ["low", "hyper"], description: "gpt-6-astra is here", badges: ["fast"] },
        { id: "gpt-5.6-luna", label: "GPT-5.6-LUNA", efforts: ["low", "xhigh"], description: "fast\u2028and\u2029light" },
        { id: "gpt-5.5", label: "GPT-5.5", efforts: ["low", "xhigh"], badges: ["fast"] },
        { id: "gpt-5.4-mini", label: "gpt-5.4-mini" },
    ]);
});

test("stays empty when the runtime cannot answer, so a catalog never fails over metadata", async () => {
    expect(await listed(undefined)).toEqual([]);
    expect(await listed(await fakeCodex(`{"id": <id>, "error": {"message": "nope"}}`))).toEqual([]);
    // One that dies before it reads a word: the write to it fails, and must end neither the read nor the daemon.
    expect(await listed("/bin/false")).toEqual([]);
});
