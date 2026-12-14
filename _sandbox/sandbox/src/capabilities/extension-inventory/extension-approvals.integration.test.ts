import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { approvedExtensions, approveExtension, extensionApprovals, forgetExtensionApproval, revokeExtensionApproval } from "./extension-approvals.js";

// The owner's yes to a workspace extension, listed where it can be taken back and undone without touching the extension.

const manifest = (name: string, extra: object = {}) =>
    ExtensionManifestSchema.parse({ publisher: "acme", name, version: "1.0.0", engines: { intentic: "^0.2.0" }, ...extra });
const historyRoot = (): string => mkdtempSync(join(tmpdir(), "extension-approvals-"));

test("approved extensions are listed newest first with the powers they were approved for", async () => {
    const history = historyRoot();
    await approveExtension(history, "acme.plain", manifest("plain"), 100);
    await approveExtension(history, "acme.backend", manifest("backend", { server: "dist/server.js" }), 200);

    expect(await approvedExtensions(history)).toEqual({
        unreadable: false,
        extensions: [
            { id: "acme.backend", powers: ["runs a backend bundle inside the daemon's extension host"], approvedAt: 200 },
            { id: "acme.plain", powers: [], approvedAt: 100 },
        ],
    });
});

// (2026-12-14) An approval kept the sentence it was given to; the agent-runs power has words of its own since, and the
// list reads it in them, while the approval itself (pinned to the key) stands.
test("an approval of POST /agent from before lists it as starting agent runs, and still approves the same manifest", async () => {
    const history = historyRoot();
    const runs = manifest("runs", { server: "dist/server.js", permissions: { daemon: ["POST /agent"] } });
    await approveExtension(history, "acme.runs", runs, 100);
    const file = join(history, "extension-approvals.json");
    const ledger = await readFile(file, "utf8");
    await writeFile(file, ledger.replace("starts agent runs on your models and subscriptions", "its backend calls the daemon route POST /agent"));

    expect((await approvedExtensions(history)).extensions[0]?.powers).toEqual([
        "runs a backend bundle inside the daemon's extension host",
        "starts agent runs on your models and subscriptions",
    ]);
    const verdict = (await extensionApprovals(history))("acme.runs", runs);
    expect(verdict.approved).toBe(true);
    expect(verdict.powers.added).toEqual([]);
});

test("taking one back returns it to waiting for a yes: not approved, and not remembered as approved before", async () => {
    const history = historyRoot();
    const backend = manifest("backend", { server: "dist/server.js" });
    await approveExtension(history, "acme.backend", backend, 100);
    await approveExtension(history, "acme.plain", manifest("plain"), 100);
    expect((await extensionApprovals(history))("acme.backend", backend).approved).toBe(true);

    expect(await revokeExtensionApproval(history, "acme.backend")).toBe(true);
    expect(await revokeExtensionApproval(history, "acme.backend")).toBe(false);

    const verdict = (await extensionApprovals(history))("acme.backend", backend);
    expect(verdict.approved).toBe(false);
    expect(verdict.approvedBefore).toBe(false);
    expect((await approvedExtensions(history)).extensions.map((extension) => extension.id)).toEqual(["acme.plain"]);
});

test("a ledger this build cannot read lists nothing and says so, and taking one back never writes over it", async () => {
    const history = historyRoot();
    await approveExtension(history, "acme.plain", manifest("plain"), 100);
    await writeFile(join(history, "extension-approvals.json"), "{ not json");

    expect(await approvedExtensions(history)).toEqual({ extensions: [], unreadable: true });
    expect(await revokeExtensionApproval(history, "acme.plain")).toBe(false);
    expect(await readFile(join(history, "extension-approvals.json"), "utf8")).toBe("{ not json");
});

test("forgetting an extension's approval, as removal does, leaves nothing listed", async () => {
    const history = historyRoot();
    await approveExtension(history, "acme.plain", manifest("plain"), 100);
    await forgetExtensionApproval(history, "acme.plain");
    expect((await approvedExtensions(history)).extensions).toEqual([]);
});
