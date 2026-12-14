import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { recordingLogger } from "../../../harness/route-fakes.testing.js";
import { recordExtensionConversation } from "../../../extensions/runtime/extension-conversations.js";
import { extensionSpentFor, type SpentForDeps } from "./spent-for.js";

// Which extension a turn's ledger row names: the one that opened its conversation, else the one declaring its job. Over
// a baked extensions tree holding Pipelines, which declares `pipeline-fix`.

const host = (): SpentForDeps => {
    const root = mkdtempSync(join(tmpdir(), "spent-for-"));
    const extensionsDir = join(root, "extensions");
    mkdirSync(join(extensionsDir, "pipelines"), { recursive: true });
    cpSync(
        join(repoRoot(import.meta.url), "_extensions", "pipelines", "intentic-extension.json"),
        join(extensionsDir, "pipelines", "intentic-extension.json"),
    );
    return {
        workspace: { root: join(root, "work") },
        files: { read: (path) => readFile(path, "utf8").catch(() => undefined) },
        capabilities: { list: async () => [] },
        config: { extensionsDir, historyRoot: join(root, "history") },
        logger: recordingLogger().logger,
    };
};

test("an extension that opened the conversation is the one its turns are spent for, whatever job they run", async () => {
    const services = host();
    await recordExtensionConversation(services.config.historyRoot, "audit-1", "acme.audit");
    expect(await extensionSpentFor(services, { conversationId: "audit-1" })).toBe("acme.audit");
    expect(await extensionSpentFor(services, { conversationId: "audit-1", job: "pipeline-fix" })).toBe("acme.audit");
});

test("a run of a job an extension declares is that extension's, though the sandbox started it", async () => {
    const services = host();
    expect(await extensionSpentFor(services, { conversationId: "fix-main", runRole: "pipeline-fix" })).toBe("intentic.pipelines");
    expect(await extensionSpentFor(services, { job: "pipeline-fix" })).toBe("intentic.pipelines");
});

test("the sandbox's own jobs, a job nobody declares and a person's turn are nobody's", async () => {
    const services = host();
    expect(await extensionSpentFor(services, { conversationId: "c-1", job: "commit-message" })).toBeUndefined();
    expect(await extensionSpentFor(services, { conversationId: "c-1", job: "nobodys-job" })).toBeUndefined();
    expect(await extensionSpentFor(services, { conversationId: "c-1" })).toBeUndefined();
});
