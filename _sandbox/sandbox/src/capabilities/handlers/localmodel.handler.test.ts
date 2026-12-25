import { serverCommand } from "./localmodel.handler.js";
import { registry } from "../registry.js";

// Pins two contracts other code trusts: the fragment's directive (what rebuild executors allowlist) and the echo (what
// the vault derives its complement from).

// A decision model reads its whole question in one batch and refuses a longer one, so the batch is the window. On a busy
// machine more threads wait on each other than work (2026-12-22), so it takes a few however many there are.
test("a decision model reads its whole window at once, on a few threads", () => {
    const decisions = { slot: "decisions", window: 2_048 } as const;
    expect(serverCommand("/models/d1.gguf", 12_345, decisions, 24)).toContain("--ctx-size 2048");
    expect(serverCommand("/models/d1.gguf", 12_345, decisions, 24)).toEndWith("--batch-size 2048 --ubatch-size 2048 --threads 4");
    expect(serverCommand("/models/d1.gguf", 12_345, decisions, 1)).toEndWith("--threads 1");
    expect(serverCommand("/models/m.gguf", 12_345, { slot: "chat", window: 100_000 }, 24)).not.toMatch(/--batch-size|--threads/);
});

// The one hard refusal: a entry that can't name which bytes to fetch must not be stored gesturing at a download nothing
// can perform. Everywhere else (missing binary, pending rebuild) is soft and stores.
test("apply refuses a custom model with no URL before anything is stored", async () => {
    const generator = registry.localmodel.apply({} as never, "m", { model: "custom" });
    await expect(generator.next()).rejects.toThrow(/GGUF URL/);
});
