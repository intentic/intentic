import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import type { CapabilityCtx } from "../capability.js";
import { netdiskHandler } from "./netdisk.handler.js";

// Ctx over a fresh temp workspace; HOME is a temp dir too, so ~/.intentic-netdisk writes land there. Every test runs
// with cifs-utils absent, the pre-rebuild state an add must survive.
const tempCtx = (remaining: Capability[] = []): { ctx: CapabilityCtx; root: string; home: string } => {
    const root = mkdtempSync(join(tmpdir(), "netdisk-cap-ws-"));
    const home = mkdtempSync(join(tmpdir(), "netdisk-cap-home-"));
    process.env["HOME"] = home;
    const ctx = {
        workspace: { root },
        files: { write: writeWorkspaceFile, read: readWorkspaceFile, remove: removeWorkspacePath },
        capabilities: { list: async () => remaining },
    } as unknown as CapabilityCtx;
    return { ctx, root, home };
};

const archive: Capability = {
    id: "archive",
    kind: "netdisk",
    config: {
        provider: "smb",
        server: "nas.local",
        share: "archive",
        username: "agent",
        password: "s3cret",
        access: "read",
        version: "auto",
        autoMount: "off",
    },
};
const credPath = (home: string, id: string): string => join(home, ".intentic-netdisk", `${id}.cred`);
const skillPath = (root: string): string => join(root, ".agents", "skills", "netdisk", "SKILL.md");

const drain = async (gen: AsyncGenerator<unknown>): Promise<void> => {
    for await (const _ of gen) {
    }
};

// Empty PATH makes the probe read "unavailable" (pending, needs a rebuild), independent of what's on the test host.
const withoutTooling = async <T>(body: () => Promise<T>): Promise<T> => {
    const path = process.env["PATH"];
    process.env["PATH"] = mkdtempSync(join(tmpdir(), "netdisk-nopath-"));
    try {
        return await body();
    } finally {
        process.env["PATH"] = path;
    }
};

test("apply stores a 0600 credentials file and the shared skill, the password in no other file", async () => {
    const { ctx, root, home } = tempCtx();
    await withoutTooling(() => drain(netdiskHandler.apply(ctx, "archive", archive.config)));

    expect(readFileSync(credPath(home, "archive"), "utf8")).toBe("username=agent\npassword=s3cret\n");
    expect(statSync(credPath(home, "archive")).mode & 0o777).toBe(0o600);
    // The password is on the credentials file alone.
    const dir = join(home, ".intentic-netdisk");
    expect(readdirSync(dir).filter((entry) => readFileSync(join(dir, entry), "utf8").includes("s3cret"))).toEqual(["archive.cred"]);
    expect(await readWorkspaceFile(skillPath(root))).toContain("netdisk mount <name>");
});

test("remove erases the credentials, and drops the shared skill only with the last disk", async () => {
    const other: Capability = { ...archive, id: "scratch" };
    const { ctx, root, home } = tempCtx([archive, other]);
    await withoutTooling(async () => {
        await drain(netdiskHandler.apply(ctx, "archive", archive.config));
        await drain(netdiskHandler.apply(ctx, "scratch", other.config));
        await netdiskHandler.remove!(ctx, "archive", archive.config);
    });
    expect(() => statSync(credPath(home, "archive"))).toThrow();
    expect(await readWorkspaceFile(skillPath(root))).toContain("name: netdisk");

    const { ctx: last, root: lastRoot } = tempCtx([other]);
    await withoutTooling(async () => {
        await drain(netdiskHandler.apply(last, "scratch", other.config));
        await netdiskHandler.remove!(last, "scratch", other.config);
    });
    // readWorkspaceFile answers undefined for a missing file: the skill went with the last disk.
    expect(await readWorkspaceFile(skillPath(lastRoot))).toBeUndefined();
});
