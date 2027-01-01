import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { controlTokensDocument, fileControlTokens } from "../auth/tokens/control-tokens.js";
import { fileGuardrails, guardrailsDocument } from "../guardrails/guardrails-store.js";
import { authRootOf } from "../state-paths.js";
import { fileUpdatePolicy, updatePolicyDocument } from "../system/updates/update-policy.js";
import { fileUpdateSkip } from "../system/updates/update-skip.js";
import { unaskedUpdate } from "./unasked-update.js";

// Pins what the platform is told about putting a version into a sleeping sandbox: yes on one nobody set anything on, and
// the owner's say, each time it is there, over that yes.

const sandbox = () => {
    const base = mkdtempSync(join(tmpdir(), "unasked-update-"));
    const workspace = join(base, "work");
    const roots = { workspace, history: join(base, "history"), auth: authRootOf({ agentAuthDir: "", workspaceRoot: workspace }) };
    return { roots, ask: (now?: number) => unaskedUpdate({ roots, version: "1.600.0", now }) };
};

it("is a yes on a sandbox whose owner set nothing, and one skipped or paused before is no longer in the way", async () => {
    const { roots, ask } = sandbox();
    expect(await ask()).toBe("yes");
    await fileUpdateSkip(roots.history).skip("1.599.0");
    await fileUpdatePolicy(roots.history).pause(1_000);
    expect(await ask(1_001)).toBe("yes");
});

it("names the owner's own say when one keeps it", async () => {
    const off = sandbox();
    await fileUpdatePolicy(off.roots.history).setAuto(false);
    expect(await off.ask()).toBe("off");

    const paused = sandbox();
    await fileUpdatePolicy(paused.roots.history).pause(1_000);
    expect(await paused.ask(999)).toBe("paused");

    const skipped = sandbox();
    await fileUpdateSkip(skipped.roots.history).skip("v1.600.0");
    expect(await skipped.ask()).toBe("skipped");

    const secure = sandbox();
    await fileGuardrails(join(secure.roots.auth, guardrailsDocument.path)).update((current) => ({ ...current, posture: "secure" }));
    expect(await secure.ask()).toBe("guardrails");

    const built = sandbox();
    await fileControlTokens(join(built.roots.history, controlTokensDocument.path)).mint("CI", "read");
    expect(await built.ask()).toBe("built-on");
});

it("is never a yes on a file it cannot read", async () => {
    const { roots, ask } = sandbox();
    const path = join(roots.history, updatePolicyDocument.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not json");
    expect(await ask()).toBe("unread");
});
