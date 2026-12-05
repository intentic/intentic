import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { smallWindows } from "./smallWindows";

// Which models of a connected Ollama get the "copy with a larger window" press. A turn on a model left out here is
// either fine as it is or cannot be helped by a copy, so a row offered wrongly is a press that writes to the owner's
// server for nothing.

// A row as the daemon's catalog writes one for an Ollama model: the window it runs or will run with, and what its
// weights could take.
const ollama = (id: string, contextWindow: number, contextWindowMax: number): Model => ({
    id,
    label: id,
    servedBy: `ollama`,
    contextWindow,
    contextWindowSource: `assumed`,
    contextWindowMax,
});

it(`offers each window the weights can take, capped at what they were trained for`, () => {
    const rows = smallWindows([ollama(`qwen3:32b`, 4_096, 40_960), ollama(`llama3.2:latest`, 4_096, 131_072)]);

    expect(rows).toEqual([
        { id: `llama3.2:latest`, label: `llama3.2:latest`, window: 4_096, rungs: [32_768, 65_536, 131_072], copies: [] },
        // 64k and 128k are both above its 40,960, so its top rung is its own maximum, once.
        { id: `qwen3:32b`, label: `qwen3:32b`, window: 4_096, rungs: [32_768, 40_960], copies: [] },
    ]);
});

it(`leaves out a model a copy cannot help, and one that needs none`, () => {
    const rows = smallWindows([
        // Weights trained for 8k: no window makes a turn fit.
        ollama(`tiny:1b`, 4_096, 8_192),
        // Already served with enough.
        ollama(`roomy:latest`, 65_536, 131_072),
        // A window nobody could read (its /api/show failed): nothing is known to be wrong with it.
        { id: `unread:latest`, label: `unread:latest`, servedBy: `ollama` },
        // Another program's model: its window is changed where it runs, not by a copy.
        { id: `lm`, label: `lm`, servedBy: `lmstudio`, contextWindow: 4_096, contextWindowSource: `assumed`, contextWindowMax: 131_072 },
        // A server that says nothing of who it is.
        { id: `vllm`, label: `vllm`, contextWindow: 8_192, contextWindowSource: `reported` },
    ]);

    expect(rows).toEqual([]);
});

it(`reports a copy already on the server instead of offering to make it again`, () => {
    const rows = smallWindows([
        ollama(`llama3.2:latest`, 4_096, 131_072),
        ollama(`llama3.2:latest-intentic-64k`, 65_536, 131_072),
        // Ollama lists an untagged name as name:latest, and the copy of one is found under it.
        ollama(`phi4`, 4_096, 65_536),
        ollama(`phi4-intentic-32k:latest`, 32_768, 65_536),
    ]);

    expect(rows).toEqual([
        {
            id: `llama3.2:latest`,
            label: `llama3.2:latest`,
            window: 4_096,
            rungs: [32_768, 131_072],
            copies: [{ id: `llama3.2:latest-intentic-64k`, tokens: 65_536 }],
        },
        { id: `phi4`, label: `phi4`, window: 4_096, rungs: [65_536], copies: [{ id: `phi4-intentic-32k:latest`, tokens: 32_768 }] },
    ]);
    // The copies themselves are large enough, so they are not rows of their own.
    expect(rows.map((row) => row.id)).not.toContain(`llama3.2:latest-intentic-64k`);
});

// A row that moved once its copy was made would move from under the pointer that made it.
it(`keeps the rows in the order of their names whether or not a copy exists`, () => {
    const before = smallWindows([ollama(`b`, 4_096, 131_072), ollama(`a`, 4_096, 131_072), ollama(`c`, 4_096, 131_072)]);
    const after = smallWindows([
        ollama(`b`, 4_096, 131_072),
        ollama(`a`, 4_096, 131_072),
        ollama(`c`, 4_096, 131_072),
        ollama(`a-intentic-32k`, 32_768, 131_072),
    ]);

    expect(before.map((row) => row.id)).toEqual([`a`, `b`, `c`]);
    expect(after.map((row) => row.id)).toEqual([`a`, `b`, `c`]);
});
