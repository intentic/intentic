import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretHostGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { fileSecretHostGuards, fileSecretHostMode, guardsUnderMode } from "./host-guards.js";

// The owner's host guards on disk: private to the daemon's user, one setting per subject and kind with its list kept
// while it is off, and never read as "every guard off" when the file is there but cannot be read.

const store = () => {
    const path = join(mkdtempSync(join(tmpdir(), "secret-hosts-")), "secret-hosts.json");
    return { path, guards: fileSecretHostGuards(path) };
};

test("keeps each subject's setting under its kind, its list kept while off, readable only by the daemon's user", async () => {
    const { path, guards } = store();
    await guards.set({ subject: "github", kind: "secret", guard: true, hosts: ["example.com"] });
    await guards.set({ subject: "github", kind: "capability", guard: false, hosts: ["api.github.com", "github.com"] });
    expect(await guards.list()).toEqual([
        { subject: "github", kind: "secret", guard: true, hosts: ["example.com"] },
        { subject: "github", kind: "capability", guard: false, hosts: ["api.github.com", "github.com"] },
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    await guards.remove("github", "secret");
    expect(await guards.list()).toEqual([{ subject: "github", kind: "capability", guard: false, hosts: ["api.github.com", "github.com"] }]);
});

test("reads a host a person wrote by hand in the pattern's own spelling, and drops what is not a host", async () => {
    const { path, guards } = store();
    writeFileSync(
        path,
        JSON.stringify({ "secret:GITHUB_TOKEN": { guard: true, hosts: ["API.GitHub.com", "https://uploads.github.com/x", "*", "evil .example"] } }),
    );
    expect(await guards.list()).toEqual([{ subject: "GITHUB_TOKEN", kind: "secret", guard: true, hosts: ["api.github.com", "uploads.github.com"] }]);
});

test("refuses a file it cannot read, rather than answering that every guard is off, and never writes over it", async () => {
    const { path, guards } = store();
    writeFileSync(path, "{ not json");
    await expect(guards.list()).rejects.toThrow("could not be read");
    await expect(guards.set({ subject: "GITHUB_TOKEN", kind: "secret", guard: true, hosts: ["api.github.com"] })).rejects.toThrow(
        "could not be read",
    );
    expect(readFileSync(path, "utf8")).toBe("{ not json");
});

// (2026-12-02) The owner's one setting over every guard: each guard deciding until it is written, private like the
// guards, and the stricter reading when its file is there but cannot be read.
test("the mode over every guard reads each until the owner turns them all off, and each again when its file is unreadable", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "secret-host-mode-")), "secret-host-mode.json");
    const mode = fileSecretHostMode(path);
    expect(await mode.get()).toBe("each");
    await mode.set("off");
    expect(await mode.get()).toBe("off");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await fileSecretHostMode(path).get()).toBe("off");
    writeFileSync(path, "{ not json");
    expect(await mode.get()).toBe("each");
    await expect(mode.set("off")).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe("{ not json");
});

test("under the mode off every guard reads as off with its list kept, and under each as it was", () => {
    const guards: readonly SecretHostGuard[] = [
        { subject: "GITHUB_TOKEN", kind: "secret", guard: true, hosts: ["api.github.com"], source: "owner" },
        { subject: "slack", kind: "capability", guard: true, hosts: ["slack.com"], source: "connector" },
    ];
    expect(guardsUnderMode("each", guards)).toBe(guards);
    expect(guardsUnderMode("off", guards)).toEqual([
        { subject: "GITHUB_TOKEN", kind: "secret", guard: false, hosts: ["api.github.com"], source: "owner" },
        { subject: "slack", kind: "capability", guard: false, hosts: ["slack.com"], source: "connector" },
    ]);
});
