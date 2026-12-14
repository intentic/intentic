import { join } from "node:path";
import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import { unstubbed } from "@intentic/testing";
import { createApp } from "../../../app.js";
import type { Services } from "../../../composition.js";
import { clientFor, errorCode } from "../../../harness/route-client.testing.js";
import { tempWorkspace } from "../../../harness/route-fakes.testing.js";
import { services } from "../../../harness/route-services.testing.js";
import type { PushStartOptions } from "../../ops/push-run.js";

// The backup routes over the daemon's HTTP surface, with the engine faked: what is checked is that each route reaches
// the engine with what it was given, refuses an unknown repository, and that a push a gate held answers CONFLICT.

const STATUS: BackupStatus = {
    automatic: true,
    repos: [{ repo: "app", state: "waiting", branch: "main", remote: "origin", upstream: "origin/main", head: "c2", ahead: 1, behind: 0, destination: "branch" }],
};

const fakeBackup = (held = false) => {
    const calls: unknown[][] = [];
    const backup = unstubbed<Services["backup"]>("backup", {
        status: async () => STATUS,
        now: async (repos) => {
            calls.push(["now", repos]);
            return STATUS;
        },
        allow: (repo, through) => {
            calls.push(["allow", repo, through]);
        },
        push: async (repo, dir, options: PushStartOptions) => {
            calls.push(["push", repo, dir, options.branch]);
            return held ? { status: "held", problem: { kind: "secret", reason: "a token in .env" } } : { status: "started" };
        },
    });
    return { backup, calls };
};

test("the status answers as the engine reads it, and Back up now names every repository or the one asked for", async () => {
    const workspace = tempWorkspace([{ name: "app" }]);
    const { backup, calls } = fakeBackup();
    const client = clientFor(createApp(services({ workspace, backup })));
    expect(await client.git.backup()).toEqual(STATUS);
    expect(await client.git.backupNow({})).toEqual(STATUS);
    expect(await client.git.backupNow({ repo: "app" })).toEqual(STATUS);
    expect(await errorCode(client.git.backupNow({ repo: "nope" }))).toBe("NOT_FOUND");
    expect(calls).toEqual([
        ["now", undefined],
        ["now", ["app"]],
    ]);
});

test("allowing what the secret check held records the commit for that repository", async () => {
    const workspace = tempWorkspace([{ name: "app" }]);
    const { backup, calls } = fakeBackup();
    const client = clientFor(createApp(services({ workspace, backup })));
    expect(await client.git.backupAllow({ repo: "app", through: "c2c2c2" })).toEqual({ ok: true });
    expect(await errorCode(client.git.backupAllow({ repo: "nope", through: "c2c2c2" }))).toBe("NOT_FOUND");
    expect(calls).toEqual([["allow", "app", "c2c2c2"]]);
});

test("the Push button goes through the engine, and a push a gate held is a conflict", async () => {
    const workspace = tempWorkspace([{ name: "app" }]);
    const going = fakeBackup();
    const client = clientFor(createApp(services({ workspace, backup: going.backup })));
    expect(await client.git.push({ repo: "app", branch: "main" })).toEqual({ ok: true });
    expect(going.calls).toEqual([["push", "app", join(workspace.root, "app"), "main"]]);

    const held = fakeBackup(true);
    const refused = clientFor(createApp(services({ workspace, backup: held.backup })));
    expect(await errorCode(refused.git.push({ repo: "app" }))).toBe("CONFLICT");
});
