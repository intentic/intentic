import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE, type Role } from "@intentic/sandbox-contract/schemas/roles";
import { createApp } from "../app.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { testConfig } from "../env.config.testing.js";
import { clientFor, proven } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryRolesStore } from "../harness/route-stores.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { approvalsDocument, fileApprovalsStore } from "./approvals-store.js";

// What a post is held to and when its yes is refused, over the daemon's own routes and X's real card (the social
// extension's manifest, which declares X's count and the switch for an account that may post longer).

const OWNER = "owner-session";
const auth = {
    authorize: async (bearer: string | undefined) => {
        if (bearer !== OWNER) {
            throw new Error("no bearer");
        }
        return proven("owner@example.com", "owner");
    },
};

const account = (id: string, platform: string, config: Record<string, string> = {}): Capability => ({ id, kind: "browser", config: { platform, ...config } });
const role = (id: string, ...capabilities: string[]): Role => ({ id, capabilities });

const ROLES = [role("social", "x-free"), role("premium", "x-long"), role("both", "x-free", "x-long"), role("video", "youtube")];
const ACCOUNTS = [account("x-free", "x"), account("x-long", "x", { longPosts: "on" }), account("youtube", "youtube")];

// Dated past the hold, so the executor the routes re-arm sleeps through the test.
const LATER = Date.now() + 10 * 60_000;
const post = (over: Partial<PostApprovalSummary>): PostApprovalSummary => ({
    id: "p",
    kind: "post",
    platform: "x",
    content: "a".repeat(281),
    status: "proposed",
    actsAs: "social",
    scheduledAt: LATER,
    ...over,
});

const sandbox = async (...items: PostApprovalSummary[]) => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "post-limits-")));
    const approvals = fileApprovalsStore(join(workspace.root, approvalsDocument.path));
    for (const item of items) {
        await approvals.upsert(item);
    }
    const capabilities = memoryCapabilitiesStore(ACCOUNTS);
    const config = { ...testConfig, historyRoot: mkdtempSync(join(tmpdir(), "post-limits-history-")) };
    const app = createApp(services({ workspace, approvals, capabilities, roles: memoryRolesStore(ROLES), config, auth }));
    return { queue: clientFor(app, { bearer: OWNER }).approvals, capabilities };
};

test("each post still to go out is held to the limit of the account it goes out as, and no other post is named", async () => {
    const { queue } = await sandbox(
        post({ id: "free" }),
        post({ id: "premium", actsAs: "premium" }),
        // Which of the two the turn would post from is not known, so the shorter one decides.
        post({ id: "either", actsAs: "both" }),
        post({ id: "every-account", actsAs: FULL_ACCESS_ROLE }),
        post({ id: "spelled-large", platform: "X" }),
        // Nobody's account is behind these, so there is none to raise.
        post({ id: "no-account", actsAs: NO_ACCOUNTS_ROLE }),
        post({ id: "nobody", actsAs: undefined }),
        post({ id: "ghost", actsAs: "left" }),
        post({ id: "wrong-site", actsAs: "video" }),
        // A platform whose card says no count of its own only warns.
        post({ id: "video", platform: "youtube", actsAs: "video" }),
        post({ id: "unknown", platform: "myspace" }),
        post({ id: "posted", status: "done" }),
    );
    const short = { limit: 280, count: "weighted" } as const;
    expect((await queue.list()).postLimits).toEqual({
        free: { ...short, account: "x-free" },
        premium: { limit: 25_000, count: "weighted" },
        either: { ...short, account: "x-free" },
        "every-account": { ...short, account: "x-free" },
        "spelled-large": { ...short, account: "x-free" },
        "no-account": short,
        nobody: short,
        ghost: short,
        "wrong-site": short,
    });
});

test("a yes to a post past its account's limit is refused and leaves it waiting, until the account may post longer", async () => {
    const long = post({});
    const { queue, capabilities } = await sandbox(long);
    await expect(queue.upsert({ ...long, status: "approved" })).rejects.toThrow('this post counts 281 characters and X (Twitter) takes 280: shorten it, or allow longer posts on the account "x-free"');
    expect((await queue.list()).approvals.map((item) => item.status)).toEqual(["proposed"]);

    await capabilities.upsert(account("x-free", "x", { longPosts: "on" }));
    await queue.upsert({ ...long, status: "approved" });
    expect((await queue.list()).approvals.map((item) => item.status)).toEqual(["approved"]);
});

test.each<[string, Partial<PostApprovalSummary>]>([
    ["at the limit", { content: "a".repeat(280) }],
    ["long only by its links, as X counts them", { content: `${"a".repeat(200)} https://intentic.dev/docs/${"b".repeat(200)}` }],
    ["on a platform that only warns", { platform: "youtube", actsAs: "video", content: "a".repeat(6_000) }],
    ["still a draft, however long", { status: "proposed", content: "a".repeat(400) }],
])("a post %s is saved", async (_, over) => {
    const item = post({ status: "approved", ...over });
    const { queue } = await sandbox();
    await queue.upsert(item);
    expect((await queue.list()).approvals).toEqual([item]);
});
