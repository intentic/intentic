import { WORKSPACE_ROOT } from "@intentic/constants";
import { join, resolve } from "node:path";
import type { BridgeHead } from "@intentic/sandbox-contract/schemas/bridge-heads";
import type { BridgeHold, Pairing } from "../config.js";
import {
    type BridgeExec,
    type BridgeMemory,
    bridgeRepo,
    type FetchResult,
    failureReason,
    holdWaiting,
    LEVEL_KEPT_MS,
    type LocalMemo,
    listSandboxRepos,
    nextHold,
    refusedRef,
    type PackFs,
    type PackTemp,
    runGitBridge,
    STALE_TEMP_MS,
    strandedTemps,
} from "../bridge/git-bridge.js";

// Maps a command-line prefix to its stdout (undefined = failure); first match wins, unscripted succeeds empty.
// `existing` is the fake filesystem; an array answers successive calls in order (last entry repeats). A fetch is
// scripted the same way (undefined = git refused it), unless `fetches` says how each one ended, in order.
const scripted = (
    handlers: Record<string, string | undefined | readonly (string | undefined)[]>,
    existing: readonly string[] = [],
    fetches: readonly FetchResult[] = [],
) => {
    const calls: string[] = [];
    const paths = new Set(existing);
    const seen = new Map<string, number>();
    const answer = async (line: string): Promise<string | undefined> => {
        calls.push(line);
        for (const [prefix, out] of Object.entries(handlers)) {
            if (line.startsWith(prefix)) {
                if (!Array.isArray(out)) {
                    return await Promise.resolve(out as string | undefined);
                }
                const nth = seen.get(prefix) ?? 0;
                seen.set(prefix, nth + 1);
                return await Promise.resolve(out[Math.min(nth, out.length - 1)]);
            }
        }
        return await Promise.resolve("");
    };
    let fetched = 0;
    const exec: BridgeExec = {
        run: async (command, args) => await answer([command, ...args].join(" ")),
        fetch: async (args) => {
            const out = await answer(["git", ...args].join(" "));
            const told = fetches[Math.min(fetched, fetches.length - 1)];
            fetched += 1;
            return told ?? { outcome: out === undefined ? "failed" : "fetched", stderr: "" };
        },
        exists: (path) => paths.has(path),
    };
    return { calls, exec };
};

// Holds kept in a map, as the pairing's record keeps them.
const remembered = (start: readonly BridgeHold[] = []) => {
    const holds = new Map(start.map((hold) => [hold.repo, hold]));
    const memory: BridgeMemory = {
        held: (repo) => holds.get(repo),
        record: async (repo, hold) => {
            if (hold === undefined) {
                holds.delete(repo);
            } else {
                holds.set(repo, hold);
            }
            await Promise.resolve();
        },
    };
    return { holds, memory };
};

// A pack folder whose listing is scripted per call (last repeats), recording what was removed.
const packFolder = (listings: readonly (readonly PackTemp[])[]) => {
    const removed: string[] = [];
    let read = 0;
    const packs: PackFs = {
        temps: async () => {
            const listing = listings[Math.min(read, listings.length - 1)] ?? [];
            read += 1;
            return await Promise.resolve(listing);
        },
        remove: async (path) => {
            removed.push(path);
            return await Promise.resolve(true);
        },
        settle: async () => await Promise.resolve(),
    };
    return { packs, removed };
};

const ALIAS = "intentic-sync-x";
// Resolved, as the bridge resolves the pack folder git names under it: on Windows that puts a drive in front.
const LOCAL = resolve("/", "home", "u", "sandbox");
const DIR = join(LOCAL, "proj");

// Stand-in object ids, hex-shaped like real `ls-remote` output.
const TIP = "a1a1a1"; // where the sandbox's main sits
const OLD = "b2b2b2"; // a local HEAD the sandbox has moved past
const DIVERGED = "c3c3c3"; // a local HEAD carrying commits the sandbox lacks
const TIP2 = "d4d4d4"; // where the sandbox's feature branch sits

// What `ls-remote --symref sandbox HEAD` answers: symref line, then tip line, both from one round trip.
const SYMREF_MAIN = `ref: refs/heads/main\tHEAD\n${TIP}\tHEAD\n`;

describe("listSandboxRepos", () => {
    it("decodes the git-dir names, drops root, and refuses ids that could escape the local dir", async () => {
        const { exec } = scripted({
            ssh: "root\nintentic\nreferences%2Feve\n..%2F..%2Fetc\n.hidden\n\n",
        });
        expect(await listSandboxRepos(exec, ALIAS)).toEqual(["intentic", "references/eve"]);
    });

    it("reports an unreachable sandbox as undefined rather than an empty repo set", async () => {
        const { exec } = scripted({ ssh: undefined });
        expect(await listSandboxRepos(exec, ALIAS)).toBeUndefined();
    });
});

describe("bridgeRepo", () => {
    it("does nothing while the worktree hasn't synced down yet", async () => {
        const { calls, exec } = scripted({});
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).toEqual([]);
    });

    it("bootstraps a repo born in the sandbox: init, remote, fetch, then a mixed reset to the sandbox tip", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": undefined, // no remote yet
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
                "git rev-parse -q --verify HEAD": undefined, // unborn — freshly initialized
                "git symbolic-ref --short -q HEAD": "main\n",
            },
            [DIR], // dir exists, dir/.git does not
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).toContain("git init -q");
        expect(calls).toContain(`git remote add sandbox ${ALIAS}:/history/gits/proj`);
        // Born here, so it may take the sandbox's shallow boundary as its own.
        expect(calls).toContain("git fetch --progress --update-shallow sandbox +refs/heads/main:refs/remotes/sandbox/main");
        expect(calls).toContain(`git reset -q ${TIP}`);
    });

    it("makes the local repo ignore the exec bit, the way every git command in the sandbox does", async () => {
        const { calls, exec } = scripted({ "git remote get-url": undefined, "git ls-remote": undefined }, [DIR, join(DIR, ".git")]);
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).toContain("git config core.fileMode false");
    });

    it("leaves a config that already reads modes the sandbox's way alone", async () => {
        const { calls, exec } = scripted({ "git config --local --get core.fileMode": "false\n", "git ls-remote": undefined }, [DIR, join(DIR, ".git")]);
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).not.toContain("git config core.fileMode false");
    });

    it("URI-encodes a nested repo id in the remote url", async () => {
        const { calls, exec } = scripted({ "git remote get-url": undefined, "git ls-remote": undefined }, [
            join(LOCAL, "references", "eve"),
            join(LOCAL, "references", "eve", ".git"),
        ]);
        await bridgeRepo(exec, ALIAS, LOCAL, "references/eve", () => undefined);
        expect(calls).toContain(`git remote add sandbox ${ALIAS}:/history/gits/references%2Feve`);
    });

    it("fast-forwards when local HEAD is an ancestor of the sandbox tip", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
                "git rev-parse -q --verify HEAD": `${OLD}\n`,
                "git symbolic-ref --short -q HEAD": "main\n",
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).toContain(`git merge-base --is-ancestor HEAD ${TIP}`);
        expect(calls).toContain(`git reset -q ${TIP}`);
    });

    it("stops at the probe when the sandbox tip hasn't moved, without fetching", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify HEAD": `${TIP}\n`,
                "git symbolic-ref --short -q HEAD": "main\n",
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls.some((line) => line.startsWith("git fetch"))).toBe(false);
        expect(calls.some((line) => line.startsWith("git reset"))).toBe(false);
        // The quiet pass makes exactly one ls-remote call.
        expect(calls.filter((line) => line.startsWith("git ls-remote"))).toHaveLength(1);
    });

    it("still follows the sandbox's branch when HEAD already sits on its tip under another name", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": `ref: refs/heads/feature\tHEAD\n${TIP2}\tHEAD\n`,
                "git rev-parse -q --verify refs/remotes/sandbox/feature": `${TIP2}\n`,
                "git rev-parse -q --verify refs/heads/feature": undefined, // no local branch of that name yet
                "git rev-parse -q --verify HEAD": `${TIP2}\n`, // same commit, different branch name
                "git symbolic-ref --short -q HEAD": "main\n",
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).toContain("git symbolic-ref HEAD refs/heads/feature");
        expect(calls).toContain(`git reset -q ${TIP2}`);
    });

    it("never resets over local staged work", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
                "git rev-parse -q --verify HEAD": `${OLD}\n`,
                "git diff --cached --quiet": undefined, // something is staged
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls.some((line) => line.startsWith("git reset"))).toBe(false);
    });

    it("never resets local commits the sandbox lacks", async () => {
        const logs: string[] = [];
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
                "git rev-parse -q --verify HEAD": `${DIVERGED}\n`,
                [`git merge-base --is-ancestor HEAD ${TIP}`]: undefined, // diverged
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", (message) => logs.push(message));
        expect(calls.some((line) => line.startsWith("git reset"))).toBe(false);
        expect(logs.join("\n")).toContain("diverge");
    });

    // The sandbox rewinds a commit the bridge already installed; HEAD then holds a commit the sandbox lacks,
    // indistinguishable from local work by ancestry alone.
    it("follows the sandbox back when it rewinds history the bridge itself installed", async () => {
        const logs: string[] = [];
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`, // where the sandbox rewound to
                "git rev-parse -q --verify refs/intentic/bridged/main": `${DIVERGED}\n`, // the bridge put local HEAD here
                "git rev-parse -q --verify HEAD": `${DIVERGED}\n`,
                "git symbolic-ref --short -q HEAD": "main\n",
                [`git merge-base --is-ancestor HEAD ${TIP}`]: undefined, // not a fast-forward
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", (message) => logs.push(message));
        expect(calls).toContain(`git reset -q ${TIP}`);
        expect(calls).toContain(`git update-ref refs/intentic/bridged/main ${TIP}`);
        expect(logs.join("\n")).toContain("rewound");
    });

    // Same shape, but local HEAD is not what the bridge installed; that's local work, so refusal stands.
    it("still refuses when the local tip is a commit the bridge never installed", async () => {
        const logs: string[] = [];
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
                "git rev-parse -q --verify refs/intentic/bridged/main": `${OLD}\n`,
                "git rev-parse -q --verify HEAD": `${DIVERGED}\n`,
                "git symbolic-ref --short -q HEAD": "main\n",
                [`git merge-base --is-ancestor HEAD ${TIP}`]: undefined,
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", (message) => logs.push(message));
        expect(calls.some((line) => line.startsWith("git reset"))).toBe(false);
        expect(logs.join("\n")).toContain("diverge");
    });

    // Detection relies on refs/intentic/bridged/main, never the remote-tracking ref: a fetch advances that
    // regardless of whether HEAD follows.
    it("still recognises its own history long after passes that fetched without moving HEAD", async () => {
        const logs: string[] = [];
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                // Far past what the bridge installed; has followed the sandbox through every pass since.
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
                "git rev-parse -q --verify refs/intentic/bridged/main": `${DIVERGED}\n`,
                "git rev-parse -q --verify HEAD": `${DIVERGED}\n`,
                "git symbolic-ref --short -q HEAD": "main\n",
                [`git merge-base --is-ancestor HEAD ${TIP}`]: undefined,
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", (message) => logs.push(message));
        expect(calls).toContain(`git reset -q ${TIP}`);
        // Confirms the decision never reads the remote-tracking ref's value before the fetch.
        const fetchAt = calls.findIndex((line) => line.startsWith("git fetch"));
        expect(calls.slice(0, fetchAt).some((line) => line.includes("refs/remotes/sandbox/main"))).toBe(false);
        expect(logs.join("\n")).toContain("rewound");
    });

    // A repo that never falls behind never hits the reset that records the marker; the quiet pass records one
    // itself so recovery doesn't need a second freeze.
    it("records what HEAD holds on a quiet pass, so an install that never falls behind still carries a marker", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/intentic/bridged/main": undefined, // never recorded
                "git rev-parse -q --verify HEAD": `${TIP}\n`, // already level with the sandbox
                "git symbolic-ref --short -q HEAD": "main\n",
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls).toContain(`git update-ref refs/intentic/bridged/main ${TIP}`);
        expect(calls.some((line) => line.startsWith("git fetch"))).toBe(false);
    });

    it("leaves an already-current marker alone rather than rewriting it every tick", async () => {
        const { calls, exec } = scripted(
            {
                "git remote get-url": `${ALIAS}:/history/gits/proj\n`,
                "git ls-remote": SYMREF_MAIN,
                "git rev-parse -q --verify refs/intentic/bridged/main": `${TIP}\n`,
                "git rev-parse -q --verify HEAD": `${TIP}\n`,
                "git symbolic-ref --short -q HEAD": "main\n",
            },
            [DIR, join(DIR, ".git")],
        );
        await bridgeRepo(exec, ALIAS, LOCAL, "proj", () => undefined);
        expect(calls.some((line) => line.startsWith("git update-ref"))).toBe(false);
    });
});

describe("runGitBridge", () => {
    const config: Pairing = { sandboxUrl: "https://s.example.dev", sandboxId: "x", mode: "sync", localDir: LOCAL };
    // A mirror-only enrollment has no localDir key at all (absent, not present-and-undefined).
    const { localDir: _localDir, ...withoutLocalDir } = config;

    it("reuses a repo list an earlier pass returned instead of re-listing over ssh", async () => {
        const { calls, exec } = scripted({});
        expect(await runGitBridge(exec, config, () => undefined, ["proj"])).toEqual(["proj"]);
        expect(calls.some((line) => line.startsWith("ssh"))).toBe(false);
    });

    it("lists over ssh when handed none, and hands the list back for the next pass", async () => {
        const { calls, exec } = scripted({ ssh: "intentic\nroot\n" });
        expect(await runGitBridge(exec, config, () => undefined, undefined)).toEqual(["intentic"]);
        expect(calls.some((line) => line.startsWith("ssh"))).toBe(true);
    });

    it("returns undefined when the sandbox is unreachable, so the next pass lists again", async () => {
        const { exec } = scripted({ ssh: undefined });
        expect(await runGitBridge(exec, config, () => undefined, undefined)).toBeUndefined();
    });

    // The owner's own repository: its `.git` is theirs, and the sandbox's history of the folder is a separate repo the
    // bridge would init, re-point and reset theirs onto. Not even listed, so a sandbox repo named like a subfolder of the
    // project can never be bridged into it.
    it("does nothing for a project pairing, not even list the sandbox's repos", async () => {
        const { calls, exec } = scripted({ ssh: "intentic\nmy-app\n" });
        const project: Pairing = { ...config, remoteDir: `${WORKSPACE_ROOT}/my-app`, project: true };
        expect(await runGitBridge(exec, project, () => undefined, undefined)).toBeUndefined();
        expect(await runGitBridge(exec, project, () => undefined, ["my-app"])).toBeUndefined();
        expect(calls).toEqual([]);
    });

    it("does nothing for a mirror-only enrollment, which has no local tree to bridge into", async () => {
        const { calls, exec } = scripted({ ssh: "intentic\n" });
        expect(await runGitBridge(exec, { ...withoutLocalDir, mode: "mirror" as const }, () => undefined, undefined)).toBeUndefined();
        expect(calls).toEqual([]);
    });
});

describe("nextHold", () => {
    const NOW = 1_000_000;
    const MINUTE = 60_000;

    it("waits ten minutes after a first stall and twice as long after each later one, up to half a day", () => {
        const first = nextHold("proj", undefined, "stalled", NOW);
        expect(first).toEqual({ repo: "proj", reason: "stalled", failures: 1, since: NOW, retryAt: NOW + 10 * MINUTE });
        const second = nextHold("proj", first, "stalled", NOW + 1);
        expect(second.retryAt - (NOW + 1)).toBe(20 * MINUTE);
        expect(second.since).toBe(NOW);
        let hold = second;
        for (let tries = 0; tries < 30; tries += 1) {
            hold = nextHold("proj", hold, "stalled", NOW);
        }
        expect(hold.retryAt - NOW).toBe(12 * 60 * MINUTE);
    });

    // Asking again whether a shallow sandbox is still cut beyond this clone fetches nothing, so it is asked within the hour.
    it("starts a fetch that ran out of time at half a day, and a shallow refusal at ten minutes capped at an hour", () => {
        expect(nextHold("proj", undefined, "too-long", NOW).retryAt - NOW).toBe(12 * 60 * MINUTE);
        expect(nextHold("proj", undefined, "shallow", NOW).retryAt - NOW).toBe(10 * MINUTE);
        let hold = nextHold("proj", undefined, "shallow", NOW);
        for (let tries = 0; tries < 10; tries += 1) {
            hold = nextHold("proj", hold, "shallow", NOW);
        }
        expect(hold.retryAt - NOW).toBe(60 * MINUTE);
    });

    // rog, 2026-10-21: an older agent's shallow hold said 96 hours; the agent that asks hourly must not keep to it.
    it("calls a hold due that waits longer than its reason waits now", () => {
        const hold = (reason: BridgeHold["reason"], wait: number): BridgeHold => ({ repo: "proj", reason, failures: 3, since: NOW, retryAt: NOW + wait });
        expect(holdWaiting(hold("shallow", 30 * MINUTE), NOW)).toBe(true);
        expect(holdWaiting(hold("shallow", 96 * 60 * MINUTE), NOW)).toBe(false);
        expect(holdWaiting(hold("stalled", 11 * 60 * MINUTE), NOW)).toBe(true);
        expect(holdWaiting(hold("stalled", 0), NOW)).toBe(false);
        expect(holdWaiting(undefined, NOW)).toBe(false);
    });

    it("reads git's shallow refusal as its own reason and anything else as a plain failure", () => {
        expect(failureReason(" ! [rejected] main -> sandbox/main (shallow roots are not allowed to be updated)")).toBe("shallow");
        expect(failureReason("fatal: Could not read from remote repository.")).toBe("failed");
    });

    // git exits 0 when it refuses a ref for a shallow boundary, keeping the stale tracking ref as it was.
    it("reads a ref git refused while exiting 0 as no fetch that landed", () => {
        expect(refusedRef("warning: rejected refs/remotes/sandbox/main because shallow roots are not allowed to be updated\n")).toBe(true);
        expect(refusedRef("remote: Enumerating objects: 5, done.\nReceiving objects: 100% (5/5), done.\n")).toBe(false);
    });
});

describe("strandedTemps", () => {
    const NOW = 10 * STALE_TEMP_MS;
    const temp = (name: string, size: number, age: number): PackTemp => ({ name, size, modifiedAt: NOW - age });

    it("takes what appeared during the fetch and what is stale, but never a file still growing or already gone", () => {
        const first = [temp("tmp_pack_new", 100, 0), temp("tmp_pack_growing", 5, 0), temp("tmp_pack_recent", 7, 60_000), temp("tmp_pack_stale", 9, STALE_TEMP_MS), temp("tmp_idx_gone", 1, 0)];
        const second = [temp("tmp_pack_new", 100, 0), temp("tmp_pack_growing", 50, 0), temp("tmp_pack_recent", 7, 60_000), temp("tmp_pack_stale", 9, STALE_TEMP_MS)];
        const before = new Set(["tmp_pack_recent", "tmp_pack_stale"]);
        expect(strandedTemps(first, second, before, NOW).map((entry) => entry.name)).toEqual(["tmp_pack_new", "tmp_pack_stale"]);
    });
});

describe("bridgeRepo holds", () => {
    const NOW = 50 * STALE_TEMP_MS;
    const MINUTE = 60_000;
    // A clone with history of its own, one commit behind the sandbox, so a pass has to fetch.
    const behind = (repo: string, extra: Record<string, string | undefined> = {}) => ({
        handlers: {
            "git remote get-url": `${ALIAS}:/history/gits/${repo}\n`,
            "git ls-remote": SYMREF_MAIN,
            "git rev-parse -q --verify refs/remotes/sandbox/main": `${TIP}\n`,
            "git rev-parse -q --verify HEAD": `${OLD}\n`,
            "git symbolic-ref --short -q HEAD": "main\n",
            "git rev-parse --git-path": ".git/objects/pack\n",
            "git rev-parse --is-shallow-repository": "false\n",
            ...extra,
        },
        existing: [join(LOCAL, repo), join(LOCAL, repo, ".git")],
    });
    const old = { name: "tmp_pack_old", size: 5, modifiedAt: NOW - 10 * MINUTE };
    const left = { name: "tmp_pack_left", size: 3 * 1024 ** 3, modifiedAt: NOW };

    it("holds a repo whose fetch stalled, removes only the pack that fetch left, and never makes a full clone shallow", async () => {
        const { handlers, existing } = behind("stall");
        const { calls, exec } = scripted(handlers, existing, [{ outcome: "stalled", stderr: "" }]);
        const { holds, memory } = remembered();
        // Listings: the hourly sweep (two reads), before the fetch, then the two reads after it.
        const { packs, removed } = packFolder([[old], [old], [old], [old, left], [old, left]]);
        const said: string[] = [];
        await bridgeRepo(exec, ALIAS, LOCAL, "stall", (line) => said.push(line), { memory, packs, now: () => NOW });
        expect(calls).toContain("git fetch --progress sandbox +refs/heads/main:refs/remotes/sandbox/main");
        expect(removed).toEqual([join(LOCAL, "stall", ".git", "objects", "pack", "tmp_pack_left")]);
        expect(holds.get("stall")).toEqual({ repo: "stall", reason: "stalled", failures: 1, since: NOW, retryAt: NOW + 10 * MINUTE });
        expect(said.join("\n")).toContain("removed the 3.0 GB it had received so far; trying again in 10 minutes");
        expect(calls.some((line) => line.startsWith("git reset"))).toBe(false);
    });

    it("leaves a held repo alone until its wait is over, then fetches and forgets the hold", async () => {
        const { handlers, existing } = behind("held");
        const hold: BridgeHold = { repo: "held", reason: "stalled", failures: 2, since: NOW - MINUTE, retryAt: NOW + MINUTE };
        const { holds, memory } = remembered([hold]);
        const { packs } = packFolder([[]]);
        const early = scripted(handlers, existing);
        await bridgeRepo(early.exec, ALIAS, LOCAL, "held", () => undefined, { memory, packs, now: () => NOW });
        expect(early.calls.some((line) => line.startsWith("git fetch"))).toBe(false);
        expect(holds.get("held")).toEqual(hold);
        const later = scripted(handlers, existing);
        const said: string[] = [];
        await bridgeRepo(later.exec, ALIAS, LOCAL, "held", (line) => said.push(line), { memory, packs, now: () => NOW + 2 * MINUTE });
        expect(later.calls.some((line) => line.startsWith("git fetch"))).toBe(true);
        expect(later.calls).toContain(`git reset -q ${TIP}`);
        expect(holds.has("held")).toBe(false);
        expect(said.join("\n")).toContain("after 2 tries that did not finish");
    });

    it("says so when a shallow sandbox copy is refused by a clone with a full history of its own", async () => {
        const { handlers, existing } = behind("shallow");
        const stderr = " ! [rejected]        main       -> sandbox/main  (shallow roots are not allowed to be updated)";
        const { exec } = scripted(handlers, existing, [{ outcome: "failed", stderr }]);
        const { holds, memory } = remembered();
        await bridgeRepo(exec, ALIAS, LOCAL, "shallow", () => undefined, { memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(holds.get("shallow")?.reason).toBe("shallow");
        expect(holds.get("shallow")?.retryAt).toBe(NOW + 10 * MINUTE);
    });

    // Where the sandbox's history is cut, and whether this clone has that commit: `cat-file -e` fails for one it lacks.
    const ROOT = "c".repeat(40);
    const cutAt = (has: boolean) => ({
        [`ssh -o BatchMode=yes ${ALIAS} git`]: "true\n",
        [`ssh -o BatchMode=yes ${ALIAS} cat`]: `${ROOT}\n`,
        "git cat-file -e": has ? "" : undefined,
    });

    it("asks the sandbox first, and fetches nothing while its copy is cut at a commit this full clone lacks", async () => {
        const { handlers, existing } = behind("probed", cutAt(false));
        const { calls, exec } = scripted(handlers, existing);
        const { holds, memory } = remembered();
        const said: string[] = [];
        await bridgeRepo(exec, ALIAS, LOCAL, "probed", (line) => said.push(line), { memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(calls).toContain(`ssh -o BatchMode=yes ${ALIAS} git --git-dir=/history/gits/probed rev-parse --is-shallow-repository`);
        expect(calls).toContain(`ssh -o BatchMode=yes ${ALIAS} cat /history/gits/probed/shallow`);
        expect(calls).toContain(`git cat-file -e ${ROOT}^{commit}`);
        expect(calls.some((line) => line.startsWith("git fetch"))).toBe(false);
        expect(holds.get("probed")).toMatchObject({ reason: "shallow", failures: 1, retryAt: NOW + 10 * MINUTE });
        expect(said.join("\n")).toContain("not fetched from the sandbox");
        // Once its wait is over it asks again, still without fetching, and waits twice as long.
        await bridgeRepo(exec, ALIAS, LOCAL, "probed", () => undefined, { memory, packs: packFolder([[]]).packs, now: () => NOW + 11 * MINUTE });
        expect(calls.some((line) => line.startsWith("git fetch"))).toBe(false);
        expect(holds.get("probed")).toMatchObject({ failures: 2, retryAt: NOW + 11 * MINUTE + 20 * MINUTE });
    });

    // rog, 2026-10-18 to 10-21: its clone held the cut commit and two weeks above it, and was held for days all the same.
    it("fetches as usual, never taking the boundary, when the sandbox is cut at commits this full clone has", async () => {
        const { handlers, existing } = behind("covered", cutAt(true));
        const { calls, exec } = scripted(handlers, existing);
        const { holds, memory } = remembered([{ repo: "covered", reason: "shallow", failures: 3, since: NOW - 72 * 60 * MINUTE, retryAt: NOW + 95 * 60 * MINUTE }]);
        await bridgeRepo(exec, ALIAS, LOCAL, "covered", () => undefined, { memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(calls).toContain("git fetch --progress sandbox +refs/heads/main:refs/remotes/sandbox/main");
        expect(calls).toContain(`git reset -q ${TIP}`);
        expect(holds.has("covered")).toBe(false);
    });

    it("holds a full clone when the sandbox says it is shallow but will not say where", async () => {
        const { handlers, existing } = behind("unlisted", { ...cutAt(true), [`ssh -o BatchMode=yes ${ALIAS} cat`]: undefined });
        const { calls, exec } = scripted(handlers, existing);
        const { holds, memory } = remembered();
        await bridgeRepo(exec, ALIAS, LOCAL, "unlisted", () => undefined, { memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(calls.some((line) => line.startsWith("git fetch"))).toBe(false);
        expect(holds.get("unlisted")?.reason).toBe("shallow");
    });

    it("fetches once the sandbox says its copy is whole", async () => {
        const { handlers, existing } = behind("whole", { ssh: "false\n" });
        const { calls, exec } = scripted(handlers, existing);
        await bridgeRepo(exec, ALIAS, LOCAL, "whole", () => undefined, { memory: remembered().memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(calls).toContain("git fetch --progress sandbox +refs/heads/main:refs/remotes/sandbox/main");
        expect(calls).toContain(`git reset -q ${TIP}`);
    });

    it("never asks the sandbox when the clone may take a shallow boundary anyway", async () => {
        const { handlers, existing } = behind("thin2", { "git rev-parse --is-shallow-repository": "true\n" });
        const { calls, exec } = scripted(handlers, existing);
        await bridgeRepo(exec, ALIAS, LOCAL, "thin2", () => undefined, { memory: remembered().memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(calls.some((line) => line.startsWith("ssh"))).toBe(false);
    });

    it("lets an already-shallow clone take the sandbox's shallow boundary", async () => {
        const { handlers, existing } = behind("thin", { "git rev-parse --is-shallow-repository": "true\n" });
        const { calls, exec } = scripted(handlers, existing);
        await bridgeRepo(exec, ALIAS, LOCAL, "thin", () => undefined, { memory: remembered().memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(calls).toContain("git fetch --progress --update-shallow sandbox +refs/heads/main:refs/remotes/sandbox/main");
    });

    it("holds nothing for a fetch this agent stopped itself", async () => {
        const { handlers, existing } = behind("stopped");
        const { exec } = scripted(handlers, existing, [{ outcome: "stopped", stderr: "" }]);
        const { holds, memory } = remembered();
        await bridgeRepo(exec, ALIAS, LOCAL, "stopped", () => undefined, { memory, packs: packFolder([[]]).packs, now: () => NOW });
        expect(holds.size).toBe(0);
    });

    it("forgets a hold once the clone is level with the sandbox (the owner fetched by hand)", async () => {
        const { handlers, existing } = behind("level", { "git rev-parse -q --verify HEAD": `${TIP}\n` });
        const { holds, memory } = remembered([{ repo: "level", reason: "too-long", failures: 1, since: NOW, retryAt: NOW + 60 * MINUTE }]);
        await bridgeRepo(scripted(handlers, existing).exec, ALIAS, LOCAL, "level", () => undefined, { memory, now: () => NOW });
        expect(holds.size).toBe(0);
    });

    it("clears an earlier agent's stale leftovers before its first fetch there, and not again within the hour", async () => {
        const { handlers, existing } = behind("leftovers");
        const stale = { name: "tmp_pack_ancient", size: 2 * 1024 ** 3, modifiedAt: NOW - 2 * STALE_TEMP_MS };
        const { packs, removed } = packFolder([[stale, old], [stale, old], [stale, old], [old]]);
        const said: string[] = [];
        const options = { memory: remembered().memory, packs, now: () => NOW };
        await bridgeRepo(scripted(handlers, existing).exec, ALIAS, LOCAL, "leftovers", (line) => said.push(line), options);
        expect(removed).toEqual([join(LOCAL, "leftovers", ".git", "objects", "pack", "tmp_pack_ancient")]);
        expect(said.join("\n")).toContain("removed 2.0 GB of half-received git packs an earlier fetch left behind");
        await bridgeRepo(scripted(handlers, existing).exec, ALIAS, LOCAL, "leftovers", () => undefined, options);
        expect(removed).toHaveLength(1);
    });

    it("sweeps a quiet repo again an hour later, so a fetch its own restart cut off minutes ago still goes", async () => {
        const { handlers, existing } = behind("cutoff", { "git rev-parse -q --verify HEAD": `${TIP}\n` });
        const cut = { name: "tmp_pack_cut", size: 1024 ** 3, modifiedAt: NOW - 10 * MINUTE };
        const { packs, removed } = packFolder([[cut]]);
        const pass = async (at: number): Promise<void> =>
            await bridgeRepo(scripted(handlers, existing).exec, ALIAS, LOCAL, "cutoff", () => undefined, { memory: remembered().memory, packs, now: () => at });
        await pass(NOW);
        expect(removed).toEqual([]);
        await pass(NOW + STALE_TEMP_MS);
        expect(removed).toEqual([join(LOCAL, "cutoff", ".git", "objects", "pack", "tmp_pack_cut")]);
        await pass(NOW + STALE_TEMP_MS + MINUTE);
        expect(removed).toHaveLength(1);
    });
});

// A sandbox that advertises its heads on /ports (PortsList.bridgeHeads): no ls-remote, no listing over SSH, and a clone
// level with it costs no process at all once read.
describe("runGitBridge against an advertising sandbox", () => {
    const config: Pairing = { sandboxUrl: "https://s.example.dev", sandboxId: "x", mode: "sync", localDir: LOCAL };
    const SHA_TIP = "a".repeat(40);
    const SHA_NEW = "e".repeat(40);
    const SHA_OTHER = "f".repeat(40);

    // Each repo's clone scripted on its own, since one pass asks several; every call is recorded as `<repo>: <line>`.
    // `sequences` answer successive calls in order (last entry repeats), ahead of `byRepo`.
    type Script = Record<string, string | undefined>;
    const clones = (byRepo: Record<string, Script>, sequences: Record<string, Record<string, readonly (string | undefined)[]>> = {}) => {
        const calls: string[] = [];
        const seen = new Map<string, number>();
        const repoOf = (cwd: string | undefined): string => Object.keys(byRepo).find((repo) => cwd === join(LOCAL, repo)) ?? "?";
        const answer = (repo: string, line: string): string | undefined => {
            calls.push(`${repo}: ${line}`);
            const sequence = Object.entries(sequences[repo] ?? {}).find(([prefix]) => line.startsWith(prefix));
            if (sequence !== undefined) {
                const nth = seen.get(`${repo} ${sequence[0]}`) ?? 0;
                seen.set(`${repo} ${sequence[0]}`, nth + 1);
                return sequence[1][Math.min(nth, sequence[1].length - 1)];
            }
            const match = Object.entries(byRepo[repo] ?? {}).find(([prefix]) => line.startsWith(prefix));
            return match === undefined ? "" : match[1];
        };
        const paths = new Set(Object.keys(byRepo).flatMap((repo) => [join(LOCAL, repo), join(LOCAL, repo, ".git")]));
        const exec: BridgeExec = {
            run: async (command, args, cwd) => await Promise.resolve(answer(repoOf(cwd), [command, ...args].join(" "))),
            fetch: async (args, cwd) => {
                const out = answer(repoOf(cwd), ["git", ...args].join(" "));
                return await Promise.resolve({ outcome: out === undefined ? "failed" : "fetched", stderr: "" } as const);
            },
            exists: (path) => paths.has(path),
        };
        return { calls, exec };
    };

    // A clone sitting on `head` of main, its marker converged, its remote already the sandbox's.
    const levelAt = (repo: string, head: string, extra: Script = {}): Script => ({
        "git config --local --get core.fileMode": "false\n",
        "git remote get-url": `${ALIAS}:/history/gits/${repo}\n`,
        "git rev-parse -q --verify HEAD": `${head}\n`,
        "git symbolic-ref --short -q HEAD": "main\n",
        "git rev-parse -q --verify refs/intentic/bridged/main": `${head}\n`,
        "git rev-parse --git-path": ".git/objects/pack\n",
        "git rev-parse --is-shallow-repository": "false\n",
        ...extra,
    });

    // Stamps every clone's `.git` as a directory and each file by what `files` says now, "-" for absent.
    const memo = (files: Map<string, string> = new Map()): LocalMemo => ({
        stamp: (path) => (path.endsWith(".git") ? "d:1" : (files.get(path) ?? "-")),
        settled: new Map(),
    });

    const options = (local: LocalMemo, advertised: readonly BridgeHead[] | undefined) => ({
        memory: remembered().memory,
        packs: packFolder([[]]).packs,
        now: () => 1_000,
        local,
        advertised,
    });

    it("asks nothing over SSH for repos level with what the sandbox advertises, and nothing at all the pass after", async () => {
        const { calls, exec } = clones({ intentic: levelAt("intentic", SHA_TIP), notes: levelAt("notes", SHA_OTHER) });
        const local = memo();
        const heads = [
            { repo: "intentic", branch: "main", tip: SHA_TIP },
            { repo: "notes", branch: "main", tip: SHA_OTHER },
        ];
        expect(await runGitBridge(exec, config, () => undefined, undefined, options(local, heads))).toEqual(["intentic", "notes"]);
        expect(calls.filter((line) => line.includes("ls-remote") || line.includes("ssh") || line.includes("fetch"))).toEqual([]);
        calls.length = 0;
        expect(await runGitBridge(exec, config, () => undefined, ["stale"], options(local, heads))).toEqual(["intentic", "notes"]);
        expect(calls).toEqual([]);
    });

    it("fetches only the repo whose advertised tip moved", async () => {
        const { calls, exec } = clones(
            { intentic: levelAt("intentic", SHA_TIP), notes: levelAt("notes", SHA_OTHER) },
            // Where the last fetch left the sandbox's branch, then where this one takes it.
            { intentic: { "git rev-parse -q --verify refs/remotes/sandbox/main": [`${SHA_TIP}\n`, `${SHA_NEW}\n`] } },
        );
        const local = memo();
        const before = [
            { repo: "intentic", branch: "main", tip: SHA_TIP },
            { repo: "notes", branch: "main", tip: SHA_OTHER },
        ];
        await runGitBridge(exec, config, () => undefined, undefined, options(local, before));
        calls.length = 0;
        const moved = [{ ...before[0]!, tip: SHA_NEW }, before[1]!];
        await runGitBridge(exec, config, () => undefined, undefined, options(local, moved));
        expect(calls.filter((line) => line.includes("git fetch"))).toEqual(["intentic: git fetch --progress sandbox +refs/heads/main:refs/remotes/sandbox/main"]);
        expect(calls).toContain(`intentic: git reset -q ${SHA_NEW}`);
        expect(calls.filter((line) => line.startsWith("notes:"))).toEqual([]);
        expect(calls.some((line) => line.includes("ls-remote"))).toBe(false);
    });

    it("never fetches again a tip it already holds when local commits keep the clone from following, and says so once", async () => {
        const said: string[] = [];
        const { calls, exec } = clones({
            intentic: levelAt("intentic", SHA_OTHER, {
                "git rev-parse -q --verify refs/remotes/sandbox/main": `${SHA_TIP}\n`, // fetched on an earlier pass
                "git rev-parse -q --verify refs/intentic/bridged/main": `${SHA_NEW}\n`,
                [`git merge-base --is-ancestor HEAD ${SHA_TIP}`]: undefined, // the owner's own commit on top
            }),
        });
        const local = memo();
        const heads = [{ repo: "intentic", branch: "main", tip: SHA_TIP }];
        await runGitBridge(exec, config, (line) => said.push(line), undefined, options(local, heads));
        expect(calls.some((line) => line.includes("fetch") || line.includes("ls-remote") || line.includes("reset"))).toBe(false);
        expect(said).toEqual(["  intentic: local commits diverge from the sandbox, leaving it alone"]);
        calls.length = 0;
        await runGitBridge(exec, config, (line) => said.push(line), undefined, options(local, heads));
        expect(calls).toEqual([]);
        expect(said).toHaveLength(1);
    });

    it("reads a clone again once one of its files moved, as the owner's own commit moves its branch", async () => {
        const files = new Map<string, string>();
        const { calls, exec } = clones({ intentic: levelAt("intentic", SHA_TIP) });
        const local = memo(files);
        const heads = [{ repo: "intentic", branch: "main", tip: SHA_TIP }];
        await runGitBridge(exec, config, () => undefined, undefined, options(local, heads));
        calls.length = 0;
        files.set(join(LOCAL, "intentic", ".git", "refs", "heads", "main"), "f:2:41:5");
        await runGitBridge(exec, config, () => undefined, undefined, options(local, heads));
        expect(calls).toContain("intentic: git rev-parse -q --verify HEAD");
        expect(calls.some((line) => line.includes("ls-remote"))).toBe(false);
    });

    it("asks git over SSH only for a repo the sandbox could not read, and leaves unborn and detached ones be", async () => {
        const { calls, exec } = clones({
            odd: levelAt("odd", SHA_TIP, { "git ls-remote": `ref: refs/heads/main\tHEAD\n${SHA_TIP}\tHEAD\n` }),
            unborn: levelAt("unborn", SHA_TIP),
            detached: levelAt("detached", SHA_TIP),
        });
        const heads = [{ repo: "odd", probe: true as const }, { repo: "unborn", branch: "main" }, { repo: "detached" }, { repo: "../escape", branch: "main", tip: SHA_TIP }];
        expect(await runGitBridge(exec, config, () => undefined, undefined, options(memo(), heads))).toEqual(["odd", "unborn", "detached"]);
        expect(calls.filter((line) => line.includes("ls-remote"))).toEqual(["odd: git ls-remote --symref sandbox HEAD"]);
        expect(calls.filter((line) => line.startsWith("unborn:") || line.startsWith("detached:"))).toEqual([]);
    });

    it("against a sandbox from before the advertisement, lists over SSH and asks ls-remote per repo, as before", async () => {
        const { calls, exec } = clones({ intentic: levelAt("intentic", SHA_TIP, { "git ls-remote": `ref: refs/heads/main\tHEAD\n${SHA_TIP}\tHEAD\n` }) });
        const listing: BridgeExec = { ...exec, run: async (command, args, cwd) => (command === "ssh" ? "intentic\nroot\n" : await exec.run(command, args, cwd)) };
        const local = memo();
        // Two passes: the kept answers are never used without an advertisement.
        expect(await runGitBridge(listing, config, () => undefined, undefined, options(local, undefined))).toEqual(["intentic"]);
        expect(await runGitBridge(listing, config, () => undefined, undefined, options(local, undefined))).toEqual(["intentic"]);
        expect(calls.filter((line) => line.includes("ls-remote"))).toEqual(["intentic: git ls-remote --symref sandbox HEAD", "intentic: git ls-remote --symref sandbox HEAD"]);
        expect(calls.filter((line) => line.endsWith("git rev-parse -q --verify HEAD"))).toHaveLength(2);
    });

    it("reads a level clone again once its verdict is older than LEVEL_KEPT_MS, whatever the stamps say", async () => {
        const { calls, exec } = clones({ intentic: levelAt("intentic", SHA_TIP) });
        const local = memo();
        const heads = [{ repo: "intentic", branch: "main", tip: SHA_TIP }];
        await runGitBridge(exec, config, () => undefined, undefined, options(local, heads));
        calls.length = 0;
        await runGitBridge(exec, config, () => undefined, undefined, { ...options(local, heads), now: () => 1_000 + LEVEL_KEPT_MS });
        expect(calls).toContain("intentic: git rev-parse -q --verify HEAD");
    });
});
