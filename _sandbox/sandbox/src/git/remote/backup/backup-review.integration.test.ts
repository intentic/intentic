import { SETTLES, waitFor } from "@intentic/testing/bun";
import { pushTheirs, sh } from "../../git.testing.js";
import { backingUp, protectMain } from "./backup.testing.js";

// The pull-request destination over real git: the review branch is what is pushed, only ever fast-forwarded, created
// again after the host deleted it, and the rounds after a merge on the host come back clean; and a hands-off sandbox
// switches to it by itself on a protected branch.

type Backing = Awaited<ReturnType<typeof backingUp>>;

const reviewed = (): Promise<Backing> => backingUp({ backupDestination: "pull-request" });

const PASSED = "git push origin main:refs/heads/intentic/main: passed";

test("a commit goes onto the review branch, never the tracked one, its pull request is opened, and one the host deleted is created again", async () => {
    const h = await reviewed();
    const tracked = await h.remote();
    const first = await h.sent({ "b.txt": "b\n" }, "Add the pricing page");
    expect(await h.remote()).toBe(tracked);
    // The branch keeps tracking what it tracked.
    await h.settles({ destination: "pull-request", upstream: "origin/main", pullRequest: { number: 1, branch: "intentic/main", base: "main", opened: true } });
    expect(h.asked[0]).toMatchObject({ branch: "intentic/main", base: "main", title: "Add the pricing page", remoteUrl: h.origin });

    // Deleted on the host; this checkout's remote-tracking ref still names it until a fetch prunes it.
    await sh(h.origin, "update-ref", "-d", "refs/heads/intentic/main");
    const second = await h.sent({ "c.txt": "c\n" }, "Fix the footer");
    expect(await sh(h.origin, "rev-parse", `${second}~1`)).toBe(first);
    expect((await h.repo()).problem).toBeUndefined();
    expect(h.pushes).toEqual([PASSED, PASSED]);
    await waitFor(() => expect(h.asked.at(-1)).toMatchObject({ title: "Fix the footer (and more)" }), SETTLES);
});

// The host merging the review branch into main.
const mergeOnHost = async (host: string, how: "merge-commit" | "squash"): Promise<void> => {
    await sh(host, "fetch", "-q", "origin");
    await sh(host, "merge", "-q", ...(how === "squash" ? ["--squash"] : ["--no-ff", "-m", "Merge pull request #1"]), "origin/intentic/main");
    if (how === "squash") {
        await sh(host, "commit", "-q", "-m", "Squashed pull request #1");
    }
    await sh(host, "push", "-q", "origin", "main");
};

test("merged with a merge commit and the branch deleted: following brings it back, and the next commit goes as a new pull request", async () => {
    const h = await reviewed();
    await h.sent({ "b.txt": "b\n" }, "Add the pricing page");
    await h.settles({ pullRequest: { number: 1 } });

    await mergeOnHost(h.theirs, "merge-commit");
    await sh(h.theirs, "push", "-q", "origin", "--delete", "intentic/main");
    expect(await h.follow()).toBe("fast-forwarded");
    // Everything saved here is on the tracked branch now: nothing to send, and no pull request left to show.
    await waitFor(async () => expect((await h.repo()).pullRequest).toBeUndefined(), SETTLES);
    expect(await h.repo()).toMatchObject({ state: "backed-up", ahead: 0, behind: 0 });
    expect(await h.backup.landed("root")).toEqual({ status: "skipped", why: "nothing-to-send" });

    await h.sent({ "c.txt": "c\n" }, "Fix the footer");
    await h.settles({ pullRequest: { number: 2 } });
    expect(h.asked.at(-1)).toMatchObject({ title: "Fix the footer" });
    expect(h.pushes).toEqual([PASSED, PASSED]);
});

test("squash-merged with the branch kept: following merges it in, and the review branch fast-forwards again", async () => {
    const h = await reviewed();
    const first = await h.sent({ "b.txt": "b\n" }, "Add the pricing page");
    await mergeOnHost(h.theirs, "squash");
    expect(await h.follow()).toBe("merged");
    // The merge that brought the squash in goes onto the review branch, on top of what it had.
    const merged = await sh(h.main, "rev-parse", "HEAD");
    expect(await sh(h.main, "rev-parse", "HEAD~1")).toBe(first);
    await waitFor(async () => expect(await h.remote("intentic/main")).toBe(merged), SETTLES);
    // Its files are what the tracked branch has: nothing to review, no pull request.
    await waitFor(async () => expect((await h.repo()).pullRequest).toBeUndefined(), SETTLES);
    expect(h.asked).toHaveLength(1);

    const next = await h.sent({ "c.txt": "c\n" }, "Fix the footer");
    expect(await sh(h.origin, "rev-parse", `${next}~1`)).toBe(merged);
    // Only what came after the squash is listed.
    await waitFor(() => expect(h.asked.at(-1)).toMatchObject({ title: "Fix the footer" }), SETTLES);
    expect(h.pushes).toEqual([PASSED, PASSED, PASSED]);
});

test("a clash with the tracked branch stands even with everything on the review branch", async () => {
    const h = await reviewed();
    await h.sent({ "b.txt": "mine\n" }, "Add the pricing page");
    await pushTheirs(h.theirs, { "b.txt": "theirs\n" });
    expect(await h.follow()).toBe("conflicted");
    await h.problem({ kind: "remote-clash", paths: ["b.txt"] });
    expect(await h.repo()).toMatchObject({ state: "problem", ahead: 0 });
});

test("hands-off, a protected branch switches backups to a pull request by itself, once: switched back by a person, the next refusal stands", async () => {
    const h = await backingUp();
    await protectMain(h.origin);
    await h.sent({ "b.txt": "b\n" }, "Add the pricing page");
    expect(h.destination()).toBe("pull-request");
    expect((await h.repo()).problem).toBeUndefined();
    expect(h.feed).toEqual(["This project only takes changes after someone reviews them, so backups are now sent for review"]);
    expect(h.pushes).toEqual(["git push origin main: failed", PASSED]);

    h.choose({ backupDestination: "branch" });
    await h.save({ "c.txt": "c\n" });
    await h.problem({ kind: "protected" });
    // A switch would have followed the refusal before the status below is read.
    expect(await h.repo()).toMatchObject({ state: "problem", destination: "branch" });
    expect(h.feed).toHaveLength(1);
});

test("hands-on never switches by itself: a protected branch is a problem the person decides on", async () => {
    const h = await backingUp({ mode: "hands-on", backupDestination: "branch" });
    await protectMain(h.origin);
    await h.save({ "b.txt": "b\n" });
    await h.backup.now();
    await h.problem({ kind: "protected" });
    expect(await h.repo()).toMatchObject({ state: "problem", destination: "branch" });
    expect(await h.remote("intentic/main")).toBe("");
});
