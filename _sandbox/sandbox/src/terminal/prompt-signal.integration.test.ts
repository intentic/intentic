import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { watchPromptSignals } from "./prompt-signal.js";

// What the image's zsh hook does on every prompt: `: >| .../prompt`, which creates the file the first time and
// truncates it in place after that. Both are what the watcher has to notice.
test("a shell reaching its prompt wakes the feed, first prompt and every one after", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prompt-signal-"));
    let signals = 0;
    const stop = watchPromptSignals(() => {
        signals += 1;
    }, dir);
    for (const write of ["created", "truncated"]) {
        const before = signals;
        writeFileSync(join(dir, "prompt"), "");
        await waitFor(() => expect(signals, `the prompt file ${write}`).toBeGreaterThan(before));
    }
    stop();
});

// A box with no /run to write in (a stripped image) loses the instant half and keeps the sampler, not the daemon.
test("a directory that cannot be created is silence, never a throw", () => {
    expect(() => watchPromptSignals(() => {}, "/proc/self/status/not-a-directory")()).not.toThrow();
});
