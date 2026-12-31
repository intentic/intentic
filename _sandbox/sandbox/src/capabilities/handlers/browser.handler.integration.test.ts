import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import { hasSession, markConnected } from "../../browser/sessions/session-store.js";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import type { CapabilityCtx } from "../capability.js";
import { browserUrls } from "../contributions.js";
import { browserHandler } from "./browser.handler.js";

// Real first-party `social` extension: every platform's entry, login URL and skill come from here.
const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

// Ctx exposing only what browserHandler touches, over a fresh temp workspace; `capabilities` is a mutable array tests
// push onto after apply, mirroring the route's upsert.
const tempCtx = (): { ctx: CapabilityCtx; root: string; capabilities: Capability[] } => {
    const root = mkdtempSync(join(tmpdir(), "browser-cap-"));
    const capabilities: Capability[] = [];
    const ctx = {
        workspace: { root },
        files: { write: writeWorkspaceFile, read: readWorkspaceFile, remove: removeWorkspacePath },
        capabilities: {
            list: async () => capabilities,
            get: async (id: string) => capabilities.find((entry) => entry.id === id),
        },
        extensionsDir: EXTENSIONS_DIR,
        historyRoot: mkdtempSync(join(tmpdir(), "cap-history-")),
    } as unknown as CapabilityCtx;
    return { ctx, root, capabilities };
};

// Runs apply then the route's post-apply upsert, together: what a real add does.
const applied = async (harness: { ctx: CapabilityCtx; capabilities: Capability[] }, entry: Capability): Promise<void> => {
    for await (const _ of browserHandler.apply(harness.ctx, entry.id, entry.config)) {
    }
    harness.capabilities.push(entry);
};

// Runs the handler's remove hook, then the store's delete, in the route's order.
const removed = async (harness: { ctx: CapabilityCtx; capabilities: Capability[] }, entry: Capability): Promise<void> => {
    await browserHandler.remove!(harness.ctx, entry.id, entry.config);
    harness.capabilities.splice(
        harness.capabilities.findIndex((candidate) => candidate.id === entry.id),
        1,
    );
};

const reddit: Capability = { id: "reddit", kind: "browser", config: { platform: "reddit" } };
// Site-group skill, named for the platform; shared by every account on it.
const skillPath = (root: string): string => join(root, ".agents", "skills", "reddit", "SKILL.md");

// Builds a generic `website` session with the answers a user would type on its form.
const session = (id: string, homeUrl: string): Capability => ({
    id,
    kind: "browser",
    config: { platform: "website", homeUrl, purpose: "read and reply to supplier tickets" },
});

const drain = async (gen: AsyncGenerator<unknown>): Promise<void> => {
    for await (const _ of gen) {
    }
};

test("apply writes the platform SKILL.md; status is pending until logged in / rebuilt", async () => {
    const harness = tempCtx();
    expect(await browserHandler.status(harness.ctx, "reddit", reddit.config)).toEqual({ state: "inactive" });

    await applied(harness, reddit);

    const skill = await readWorkspaceFile(skillPath(harness.root));
    expect(skill).toContain("name: reddit");
    expect(skill).toContain("https://www.reddit.com");
    expect(skill).toContain("browser_snapshot");
    expect(skill).toContain("- `reddit`");
    expect(skill).toMatch(/^description: .*Connected accounts: reddit\./m);
    // Pending regardless of Xvfb: there is no session yet, either way.
    expect((await browserHandler.status(harness.ctx, "reddit", reddit.config)).state).toBe("pending");
});

test("removing the site's last account deletes the group skill; status returns to inactive", async () => {
    const harness = tempCtx();
    await applied(harness, reddit);
    await removed(harness, reddit);
    expect(await readWorkspaceFile(skillPath(harness.root))).toBeUndefined();
    expect(await browserHandler.status(harness.ctx, "reddit", reddit.config)).toEqual({ state: "inactive" });
});

test("an identity-born account's roster line names its identity, and its removal keeps the shared profile", async () => {
    const main: Capability = { id: "main", kind: "identity", config: { email: "studio@gmail.com", openAccounts: "off" } };
    const harness = tempCtx();
    harness.capabilities.push(main);
    const born: Capability = { id: "reddit", kind: "browser", config: { platform: "reddit", identity: "main" } };

    await applied(harness, born);
    const skill = await readWorkspaceFile(skillPath(harness.root));
    expect(skill).toContain("- `reddit`: born of the identity `main` (studio@gmail.com)");
    expect(skill).toContain("SSO FIRST");

    await markConnected(harness.root, "main");
    await markConnected(harness.root, "reddit");
    await removed(harness, born);
    expect(await hasSession(harness.root, "reddit")).toBe(false);
    expect(await hasSession(harness.root, "main")).toBe(true);

    const dangling: Capability = { id: "x", kind: "browser", config: { platform: "x", identity: "ghost" } };
    await expect(drain(browserHandler.apply(harness.ctx, "x", dangling.config))).rejects.toThrow(/no identity "ghost"/);
});

test("a generic browser session connects a site that has no entry of its own, grouped by its host", async () => {
    const harness = tempCtx();
    const acme = session("acme", "https://admin.acme.com/dashboard");

    await applied(harness, acme);

    const skill = await readWorkspaceFile(join(harness.root, ".agents", "skills", "admin-acme-com", "SKILL.md"));
    expect(skill).toContain("name: admin-acme-com");
    expect(skill).toMatch(/^description: .*admin\.acme\.com.*Connected accounts: acme\./m);
    expect(skill).toContain("https://admin.acme.com/dashboard");
    expect(skill).toContain("supplier tickets");
    expect(skill).not.toContain("${");
    expect(skill).toContain("browser_snapshot");
    expect(skill).toContain("- `acme`");
    expect((await browserHandler.status(harness.ctx, "acme", acme.config)).state).toBe("pending");
});

test("a session's sign-in page falls back to the page it opens on", () => {
    const entry = { kind: "browser", id: "website", fields: [], skill: "s" } as unknown as CapabilityContribution;
    expect(browserUrls(entry, { platform: "website", homeUrl: "https://admin.acme.com/dashboard" })).toEqual({
        homeUrl: "https://admin.acme.com/dashboard",
        loginUrl: "https://admin.acme.com/dashboard",
    });
    expect(browserUrls(entry, { platform: "website", homeUrl: "https://admin.acme.com/", loginUrl: "https://id.acme.com/signin" })).toEqual({
        homeUrl: "https://admin.acme.com/",
        loginUrl: "https://id.acme.com/signin",
    });
    // Manifest pins the default; config still overrides it (a preset pointed at a self-hosted instance).
    const pinned = {
        kind: "browser",
        id: "npmjs",
        fields: [],
        skill: "s",
        loginUrl: "https://a/login",
        homeUrl: "https://a/",
    } as unknown as CapabilityContribution;
    expect(browserUrls(pinned, { platform: "npmjs" })).toEqual({ loginUrl: "https://a/login", homeUrl: "https://a/" });
    expect(browserUrls(pinned, { platform: "npmjs", homeUrl: "https://mine/" })?.homeUrl).toBe("https://mine/");
    expect(browserUrls(entry, { platform: "website" })).toBeUndefined();
});

test("a session with no page to open, or a page that is not a web address, fails the add", async () => {
    const { ctx } = tempCtx();
    await expect(drain(browserHandler.apply(ctx, "acme", { platform: "website", purpose: "x" }))).rejects.toThrow(/needs a page to open/);
    await expect(drain(browserHandler.apply(ctx, "acme", { platform: "website", homeUrl: "admin.acme.com", purpose: "x" }))).rejects.toThrow(
        /not a web address/,
    );
});

test("a second account of the same site is its own connection on the shared site skill", async () => {
    const harness = tempCtx();
    const work: Capability = { id: "reddit-work", kind: "browser", config: { platform: "reddit" } };
    const personal: Capability = { id: "reddit-personal", kind: "browser", config: { platform: "reddit" } };

    await applied(harness, work);
    await applied(harness, personal);

    const skill = await readWorkspaceFile(skillPath(harness.root));
    expect(skill).toContain("- `reddit-work`");
    expect(skill).toContain("- `reddit-personal`");
    expect(skill).toMatch(/^description: .*Connected accounts: reddit-personal, reddit-work\./m);

    // Skipped when the browser pack isn't installed: both accounts then pend on the rebuild instead.
    await markConnected(harness.root, "reddit-work");
    const status = await browserHandler.status(harness.ctx, "reddit-work", work.config);
    if (!String(status.detail ?? "").includes("rebuild")) {
        expect(status).toEqual({ state: "active" });
        expect((await browserHandler.status(harness.ctx, "reddit-personal", personal.config)).detail).toContain("log in");
    }

    await markConnected(harness.root, "reddit-personal");
    await removed(harness, work);
    const remaining = await readWorkspaceFile(skillPath(harness.root));
    expect(remaining).not.toContain("- `reddit-work`");
    expect(remaining).toContain("- `reddit-personal`");
    expect(await hasSession(harness.root, "reddit-work")).toBe(false);
    expect(await hasSession(harness.root, "reddit-personal")).toBe(true);
});
