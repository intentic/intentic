import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { opt } from "../opt.js";
import type { SecretAccess, SecretUseReport } from "../secrets/secret-access.js";
import { runJsTool } from "./js-tool.js";

/* The handler end to end: real scripts through the bare handler, because the server wrapper is registration and the SDK's to test. */

const answerTo = (input: Parameters<typeof runJsTool>[1], secrets?: SecretAccess): Promise<string> => {
    const dir = mkdtempSync(join(tmpdir(), "js-tool-"));
    return runJsTool(
        {
            plan: { cwd: dir, env: {}, readRoots: [dir], writeRoots: [dir], allowSpawn: false },
            placement: undefined,
            signal: new AbortController().signal,
            ...opt("secrets", secrets),
        },
        input,
    );
};

const stored = (uses: SecretUseReport[]): SecretAccess => ({
    list: async () => [{ name: "API_TOKEN", value: "sk-live-abc", source: "sandbox" }],
    used: (use) => uses.push(use),
    // Nothing is gated in this sandbox, which is the ordinary case: the gate answers allow and attributes
    // nothing. The gated cases live beside the exit itself (agent/agent-secrets.test.ts).
    release: async () => ({ ok: true }),
});

test("a secret reference resolves on the way into the process, and the use is filed on the code lane", async () => {
    const uses: SecretUseReport[] = [];
    const answer = await answerTo({ code: 'console.log("token is", "{{secret:API_TOKEN}}".length);' }, stored(uses));
    // The VALUE reached the script (11 chars; the unresolved reference would be 20): measured, never echoed.
    expect(answer).toBe("token is 11\n\nexit 0");
    expect(uses).toEqual([{ name: "API_TOKEN", lane: "code", detail: expect.stringContaining("token is") }]);
});

test("an unknown reference refuses the run and names what exists", async () => {
    const uses: SecretUseReport[] = [];
    const answer = await answerTo({ code: 'console.log("{{secret:NOPE}}");' }, stored(uses));
    expect(answer).toContain('no stored secret named "NOPE"');
    expect(answer).toContain("API_TOKEN");
    expect(uses).toEqual([]);
});

// The schema once refused anything outside 1..600 or fractional, which cost the model a retry; now the handler clamps.
test("the timeout asked for reaches the kill, clamped when out of range rather than refused", async () => {
    const answer = await answerTo({ code: "await new Promise((resolve) => setTimeout(resolve, 60_000));", timeoutSeconds: 0.2 });
    expect(answer).toContain("killed: still running at the 1s timeout");
});
