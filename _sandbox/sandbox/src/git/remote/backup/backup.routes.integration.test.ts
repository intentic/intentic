import { join } from "node:path";
import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import { unstubbed } from "@intentic/testing";
import { createApp } from "../../../app.js";
import type { Services } from "../../../composition.js";
import { clientFor, errorCode } from "../../../harness/route-client.testing.js";
import { tempWorkspace } from "../../../harness/route-fakes.testing.js";
import { services } from "../../../harness/route-services.testing.js";

test("each route reaches the engine with what it was given, an unknown repository never does, and a push a gate held is a conflict", async () => {
    const workspace = tempWorkspace([{ name: "app" }]);
    const status: BackupStatus = { automatic: true, repos: [] };
    const calls: unknown[][] = [];
    const backup = unstubbed<Services["backup"]>("backup", {
        status: async () => status,
        now: async (repos) => {
            calls.push(["now", repos]);
            return status;
        },
        allow: (repo, through) => void calls.push(["allow", repo, through]),
        push: async (repo, dir, { branch }) => {
            calls.push(["push", repo, dir, branch]);
            return branch === "held" ? { status: "held", problem: { kind: "secret", reason: "a token in .env" } } : { status: "started" };
        },
    });
    const { git } = clientFor(createApp(services({ workspace, backup })));
    expect([await git.backup(), await git.backupNow({}), await git.backupNow({ repo: "app" })]).toEqual([status, status, status]);
    await git.backupAllow({ repo: "app", through: "c2c2c2" });
    await git.push({ repo: "app", branch: "main" });
    expect(await errorCode(git.push({ repo: "app", branch: "held" }))).toBe("CONFLICT");
    expect(await errorCode(git.backupNow({ repo: "nope" }))).toBe("NOT_FOUND");
    expect(await errorCode(git.backupAllow({ repo: "nope", through: "c2c2c2" }))).toBe("NOT_FOUND");
    const dir = join(workspace.root, "app");
    expect(calls).toEqual([["now", undefined], ["now", ["app"]], ["allow", "app", "c2c2c2"], ["push", "app", dir, "main"], ["push", "app", dir, "held"]]);
});
