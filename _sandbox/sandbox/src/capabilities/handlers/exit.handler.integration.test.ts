import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ExitConfig } from "@intentic/sandbox-contract/schemas/exit";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import type { CapabilityCtx } from "../capability.js";
import { exitHandler } from "./exit.handler.js";

// Ctx over a fresh temp workspace; HOME is a temp dir too, so ~/.intentic-exit writes land there. Every test runs with
// the exit tooling absent, the pre-rebuild state an add must survive.
const tempCtx = (remaining: Capability[] = []): { ctx: CapabilityCtx; root: string; home: string } => {
    const root = mkdtempSync(join(tmpdir(), "exit-cap-ws-"));
    const home = mkdtempSync(join(tmpdir(), "exit-cap-home-"));
    process.env["HOME"] = home;
    const ctx = {
        workspace: { root },
        files: { write: writeWorkspaceFile, read: readWorkspaceFile, remove: removeWorkspacePath },
        capabilities: { list: async () => remaining },
    } as unknown as CapabilityCtx;
    return { ctx, root, home };
};

// Named `geo`, not `exit`: a shell builtin swallows that name, so the skill takes the CLI's real name.
const skillPath = (root: string): string => join(root, ".agents", "skills", "geo", "SKILL.md");

const tor = (autoStart: "on" | "off" = "off", country?: string): ExitConfig =>
    ({ provider: "tor", autoStart, ...(country === undefined ? {} : { country }) }) as ExitConfig;
const vpngate: ExitConfig = { provider: "vpngate", autoStart: "off" } as ExitConfig;

const drain = async (gen: AsyncGenerator<unknown>): Promise<string[]> => {
    const lines: string[] = [];
    for await (const line of gen) {
        const message = (line as { message?: unknown }).message;
        if (typeof message === "string") {
            lines.push(message);
        }
    }
    return lines;
};

const fragments = async (config: ExitConfig): Promise<string[]> => {
    const result = await exitHandler.fragment?.(config);
    return result === undefined ? [] : typeof result === "string" ? [result] : [...result];
};

test("a tor exit asks for NO container privileges: that is what makes it the cheap default", async () => {
    // Tor publishes its own SOCKS port; it needs neither a tun device nor NET_ADMIN.
    const blocks = await fragments(tor());
    expect(blocks.join("\n")).toContain("install -y --no-install-recommends tor");
    expect(blocks.join("\n")).not.toContain("intentic:runtime");
});

test("removing the last exit takes the shared skill with it, and an earlier one does not", async () => {
    const { ctx, root } = tempCtx();
    await drain(exitHandler.apply(ctx, "berlin", tor()));
    expect(() => readFileSync(skillPath(root), "utf8")).not.toThrow();

    // The route removes the manifest entry after the handler; the list here still holds the one being removed.
    const withTwo = tempCtx([
        { id: "berlin", kind: "exit", config: tor() },
        { id: "osaka", kind: "exit", config: vpngate },
    ]);
    await drain(exitHandler.apply(withTwo.ctx, "berlin", tor()));
    await exitHandler.remove?.(withTwo.ctx, "berlin", tor());
    expect(() => readFileSync(skillPath(withTwo.root), "utf8")).not.toThrow();

    await exitHandler.remove?.(ctx, "berlin", tor());
    expect(() => readFileSync(skillPath(root), "utf8")).toThrow();
});
