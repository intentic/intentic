import { agentAssetName, agentAssetUrl, agentPath, launcherAssetName, launcherAssetUrl, launcherPath } from "./release.js";
import { runUpgrade, SOURCE_BUILD_LEASE_MS, type UpgradeExec, type UpgradeOutcome, upgradeMessage, upgradeStop } from "./upgrade.js";

// Records every effect in order, so a test checks the sequence and not just the outcome. Three versions are scripted
// (downloaded, running, came up) because collapsing them let "upgraded" mean only "bytes on disk".
interface Scripted {
    /** What the probe says landed. Undefined is a download that is not an agent at all. */
    readonly downloaded?: string | undefined;
    /** What the agent holding the pidfile runs before anything happens. Undefined is nothing running. */
    readonly running?: string | undefined;
    /** What comes up when the supervisor restarts it. Defaults to what was downloaded; undefined is nothing came up. */
    readonly came?: string | undefined;
    /** Why the download does not match the release's signed SHA256SUMS. Undefined (the default) is that it does. */
    readonly mismatch?: string | undefined;
}

const TARGET = "2.0.0";

const scripted = (overrides: Partial<UpgradeExec> & Scripted = {}) => {
    const steps: string[] = [];
    const downloaded = "downloaded" in overrides ? overrides.downloaded : TARGET;
    const running = "running" in overrides ? overrides.running : "1.0.0";
    const exec: UpgradeExec = {
        agent: agentPath,
        fetchTo: async (url, dest) => void steps.push(`fetch ${url} → ${dest}`),
        verify: async (version, files) => {
            steps.push(`verify ${version} ${files.map((file) => `${file.name}=${file.path}`).join(" ")}`);
            return await Promise.resolve(overrides.mismatch);
        },
        probe: (binary) => {
            steps.push(`probe ${binary}`);
            return downloaded;
        },
        swap: async (from, to) => void steps.push(`swap ${from} → ${to}`),
        vacate: async (path) => void steps.push(`vacate ${path}`),
        runningBuild: async () => await Promise.resolve(running),
        restart: async () => {
            steps.push(`restart`);
            return await Promise.resolve("came" in overrides ? overrides.came : downloaded);
        },
        discard: async (path) => void steps.push(`discard ${path}`),
        withLauncher: false,
        installedAgeMs: async () => await Promise.resolve(60_000),
        ...overrides,
    };
    return { steps, exec };
};

const upgrade = async (exec: UpgradeExec, installed: string, target = TARGET, force = false): Promise<UpgradeOutcome> =>
    await runUpgrade(exec, target, installed, force, () => undefined);

const staged = `${agentPath}.new-${TARGET}`;
const previous = `${agentPath}.previous`;

describe("runUpgrade", () => {
    // Two environments of one PC must land on the same bytes, and a tag is the only name that means one set of them.
    it("downloads exactly the release it was given, into a part file named for it", async () => {
        const { steps, exec } = scripted();
        expect(await upgrade(exec, "1.0.0")).toEqual({ kind: "upgraded", from: "1.0.0", to: TARGET });
        expect(steps[0]).toBe(`fetch ${agentAssetUrl(TARGET)} → ${staged}`);
    });

    it("verifies the download before anything on this machine is touched", async () => {
        const { steps, exec } = scripted();
        await upgrade(exec, "1.0.0");
        expect(steps.indexOf(`probe ${staged}`)).toBeLessThan(steps.indexOf(`swap ${agentPath} → ${previous}`));
    });

    // The probe RUNS the download, so a substituted binary must be caught before it, by the release's signed sums.
    it("checks the download against the release's SHA256SUMS before running it", async () => {
        const { steps, exec } = scripted();
        await upgrade(exec, "1.0.0");
        expect(steps).toContain(`verify ${TARGET} ${agentAssetName()}=${staged}`);
        expect(steps.indexOf(`verify ${TARGET} ${agentAssetName()}=${staged}`)).toBeLessThan(steps.indexOf(`probe ${staged}`));
    });

    it("deletes a download that does not check out, runs none of it, and keeps the agent it has", async () => {
        const { steps, exec } = scripted({ mismatch: "the downloaded intentic-machine-linux-amd64 is not the one v2.0.0 published" });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome).toEqual({
            kind: "failed",
            reason: "the download did not check out (the downloaded intentic-machine-linux-amd64 is not the one v2.0.0 published), so it was deleted and the agent you have is kept.",
        });
        expect(steps.some((step) => step.startsWith("probe") || step.startsWith("swap") || step === "restart")).toBe(false);
        expect(steps).toContain(`discard ${staged}`);
    });

    // Swapping first means whoever restarts the agent (systemd, the logon task, the Windows side) starts the new file:
    // stopping first left a window in which a supervisor brought the OLD build back. The replaced binary is KEPT: the new
    // agent drops it once it has run for ten minutes, and puts it back if it keeps crashing first (agent-trial.ts).
    it("swaps the new binary in before restarting through the supervisor, never stops the agent first, and keeps the old one", async () => {
        const { steps, exec } = scripted();
        await upgrade(exec, "1.0.0");
        expect(steps.filter((step) => !step.startsWith("fetch") && !step.startsWith("verify") && !step.startsWith("probe"))).toEqual([
            `vacate ${previous}`,
            `swap ${agentPath} → ${previous}`,
            `swap ${staged} → ${agentPath}`,
            `restart`,
        ]);
    });

    // A rename refused part way used to throw out of the upgrade, and out of setup's self-update with it; one refused
    // after the agent had moved to `.previous` left nothing in its place. Every rename made is put back, newest first.
    it("puts back what it had moved when a rename is refused part way, and says so instead of throwing", async () => {
        const refused = new Error(`EPERM: operation not permitted, rename '${staged}' -> '${agentPath}'`);
        const { steps, exec } = scripted({
            swap: async (from, to) => {
                steps.push(`swap ${from} → ${to}`);
                return from === staged ? await Promise.reject(refused) : undefined;
            },
        });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome).toEqual({
            kind: "failed",
            reason: `the new files could not be put in place (${refused.message}), so the ones already moved were put back and nothing was changed.`,
        });
        expect(steps.slice(steps.indexOf(`vacate ${previous}`))).toEqual([
            `vacate ${previous}`,
            `swap ${agentPath} → ${previous}`,
            `swap ${staged} → ${agentPath}`,
            `swap ${previous} → ${agentPath}`,
        ]);
        expect(steps).not.toContain("restart");
    });

    it("says so when putting back what had moved is refused too", async () => {
        const { steps, exec } = scripted({
            swap: async (from, to) => {
                steps.push(`swap ${from} → ${to}`);
                return from === staged || from === previous ? await Promise.reject(new Error(`EPERM: ${from}`)) : undefined;
            },
        });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome).toEqual({
            kind: "failed",
            reason: `the new files could not be put in place (EPERM: ${staged}), and putting back the ones already moved failed too (EPERM: ${previous}).`,
        });
        expect(steps).not.toContain("restart");
    });

    // A captive-portal page, a truncated body, or the wrong architecture all download fine and aren't an agent.
    it("keeps the working agent when what downloaded doesn't run", async () => {
        const { steps, exec } = scripted({ downloaded: undefined });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome.kind).toBe("failed");
        expect(steps.some((step) => step.startsWith("swap"))).toBe(false);
        expect(steps).toContain(`discard ${staged}`);
    });

    it("refuses a download that is an agent, but of another release than the one asked for", async () => {
        const { steps, exec } = scripted({ downloaded: "1.9.0" });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome.kind === "failed" && outcome.reason).toContain("1.9.0");
        expect(steps.some((step) => step.startsWith("swap"))).toBe(false);
    });

    it("reports a download that never arrived, keeping what did arrive so the next run resumes it", async () => {
        const { steps, exec } = scripted({ fetchTo: () => Promise.reject(new Error("getaddrinfo ENOTFOUND")) });
        const outcome = await upgrade(exec, "1.0.0");
        expect(upgradeMessage(outcome)).toContain("ENOTFOUND");
        expect(upgradeMessage(outcome)).toContain("continues");
        expect(steps).not.toContain(`discard ${staged}`);
        expect(steps.some((step) => step.startsWith("swap") || step === "restart")).toBe(false);
    });

    // The one failure no check can front-run: the binary answers `version` but can't stay up here.
    it("restores the previous agent and restarts it when the new one won't stay up", async () => {
        const { steps, exec } = scripted({ came: undefined });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome.kind).toBe("failed");
        expect(upgradeMessage(outcome)).toContain("1.0.0");
        expect(steps.slice(-2)).toEqual([`swap ${previous} → ${agentPath}`, `restart`]);
        expect(steps).not.toContain(`discard ${previous}`);
    });

    // A deliberately stopped agent stays stopped; upgrading isn't consent to start it. Its trial begins at its first
    // start, so the binary it replaced is kept for that.
    it("doesn't start an agent that wasn't running before", async () => {
        const { steps, exec } = scripted({ running: undefined });
        expect(await upgrade(exec, "1.0.0")).toEqual({ kind: "upgraded", from: "1.0.0", to: TARGET });
        expect(steps).not.toContain("restart");
        expect(steps).not.toContain(`discard ${previous}`);
    });

    // (2026-11-20, intentic#49) With nothing running, the swap was the end of it: an antivirus that removes or refuses the
    // agent at its own path left nothing there that would start, and the login entry pointing at it.
    it("puts the previous agent back when the new one, with nothing running, does not run once in place", async () => {
        const { steps, exec } = scripted({
            running: undefined,
            probe: (binary) => {
                steps.push(`probe ${binary}`);
                return binary === staged ? TARGET : undefined;
            },
            blocked: (binary) => `Please allow Intentic on this PC: security software removes ${binary} as soon as it is put in place.`,
        });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome.kind).toBe("failed");
        expect(upgradeMessage(outcome)).toContain("1.0.0 was put back");
        expect(upgradeMessage(outcome)).toContain(`security software removes ${agentPath}`);
        expect(steps).toContain(`probe ${agentPath}`);
        expect(steps.at(-1)).toBe(`swap ${previous} → ${agentPath}`);
        expect(steps).not.toContain("restart");
    });

    it("says what security software did to a download that does not run, and keeps the agent it has", async () => {
        const { steps, exec } = scripted({ downloaded: undefined, blocked: () => "Please allow Intentic on this PC." });
        const outcome = await upgrade(exec, "1.0.0");
        expect(upgradeMessage(outcome)).toContain("keeping the one you have. Please allow Intentic on this PC.");
        expect(steps.some((step) => step.startsWith("swap"))).toBe(false);
    });

    // A direct start whose agent stopped at once THROWS (spawnDetached). Escaping from here, it skipped the put-back and
    // left the new, broken binary installed with nothing running.
    it("puts the previous agent back when the restart throws, and restarts that one", async () => {
        let restarts = 0;
        const { steps, exec } = scripted({
            restart: async () => {
                restarts += 1;
                steps.push("restart");
                return restarts === 1 ? await Promise.reject(new Error("the background agent started and stopped immediately")) : "1.0.0";
            },
        });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome).toEqual({ kind: "failed", reason: `the new agent (${TARGET}) wouldn't start, so 1.0.0 was restored and is running again.` });
        expect(steps.slice(-3)).toEqual(["restart", `swap ${previous} → ${agentPath}`, "restart"]);
    });

    // A put-back Windows refuses (a process still running from the new file) is said, not thrown: the restart after it
    // still runs, and the kept copy stays for the new agent's own trial to put back.
    it("still restarts, and says the previous agent could not go back, when putting it back is refused", async () => {
        const { steps, exec } = scripted({
            came: undefined,
            swap: async (from, to) => {
                steps.push(`swap ${from} → ${to}`);
                return from === previous ? await Promise.reject(new Error("EPERM: operation not permitted")) : undefined;
            },
        });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome).toEqual({
            kind: "failed",
            reason: `the new agent (${TARGET}) wouldn't start, and putting 1.0.0 back was refused (EPERM: operation not permitted). The copy of 1.0.0 is kept, and goes back by itself if the new one keeps stopping.`,
            fix: "intentic-machine run",
        });
        expect(steps.slice(-2)).toEqual([`swap ${previous} → ${agentPath}`, "restart"]);
        expect(steps).not.toContain(`discard ${previous}`);
    });

    // The swap landed but something else is serving; not a rollback, since the bytes are in place.
    it("names the build still serving when the agent that came up isn't the one installed", async () => {
        const { steps, exec } = scripted({ came: "1.0.0" });
        expect(await upgrade(exec, "1.0.0")).toEqual({ kind: "agent-behind", installed: TARGET, running: "1.0.0" });
        expect(steps).not.toContain(`swap ${previous} → ${agentPath}`);
    });
});

// The launcher stub the logon task runs ships in every release beside the agent, so on Windows the two move as one.
describe("runUpgrade with the Windows launcher", () => {
    const launcherStaged = `${launcherPath}.new-${TARGET}`;
    const launcherPrevious = `${launcherPath}.previous`;

    it("checks the launcher against the same release's sums as the agent, in one pass", async () => {
        const { steps, exec } = scripted({ withLauncher: true });
        await upgrade(exec, "1.0.0");
        expect(steps).toContain(`verify ${TARGET} ${launcherAssetName()}=${launcherStaged} ${agentAssetName()}=${staged}`);
    });

    it("fetches the launcher of the same release and swaps it in before the agent", async () => {
        const { steps, exec } = scripted({ withLauncher: true });
        expect((await upgrade(exec, "1.0.0")).kind).toBe("upgraded");
        expect(steps).toContain(`fetch ${launcherAssetUrl(TARGET)} → ${launcherStaged}`);
        expect(steps.indexOf(`swap ${launcherStaged} → ${launcherPath}`)).toBeLessThan(steps.indexOf(`swap ${staged} → ${agentPath}`));
    });

    it("puts both back, the agent first, when the new agent won't stay up", async () => {
        const { steps, exec } = scripted({ withLauncher: true, came: undefined });
        await upgrade(exec, "1.0.0");
        expect(steps.slice(-3)).toEqual([`swap ${previous} → ${agentPath}`, `swap ${launcherPrevious} → ${launcherPath}`, `restart`]);
    });

    // (2026-10-21) The launcher is shared with the keyring's session, which can outlive an agent upgrade and go on running
    // from the `.previous` that upgrade left. Windows refuses to replace that file but lets it be renamed, so it is
    // cleared out of the way before the current launcher moves onto it.
    it("clears a `.previous` a running process still holds before moving the launcher onto it, and the swap goes on", async () => {
        const held = new Set([launcherPrevious]);
        const { steps, exec } = scripted({
            withLauncher: true,
            vacate: async (path) => void steps.push(held.delete(path) ? `set aside ${path}` : `vacate ${path}`),
            swap: async (from, to) => {
                steps.push(`swap ${from} → ${to}`);
                return held.has(to) ? await Promise.reject(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`)) : undefined;
            },
        });
        expect(await upgrade(exec, "1.0.0")).toEqual({ kind: "upgraded", from: "1.0.0", to: TARGET });
        expect(steps.filter((step) => step.startsWith("set aside") || step.startsWith("vacate") || step.startsWith("swap"))).toEqual([
            `set aside ${launcherPrevious}`,
            `swap ${launcherPath} → ${launcherPrevious}`,
            `swap ${launcherStaged} → ${launcherPath}`,
            `vacate ${previous}`,
            `swap ${agentPath} → ${previous}`,
            `swap ${staged} → ${agentPath}`,
        ]);
    });

    it("puts the launcher back when the agent's own piece is refused after it, and restarts nothing", async () => {
        const { steps, exec } = scripted({
            withLauncher: true,
            vacate: async (path) =>
                path === previous
                    ? await Promise.reject(new Error(`EPERM: operation not permitted, rename '${previous}'`))
                    : void steps.push(`vacate ${path}`),
        });
        const outcome = await upgrade(exec, "1.0.0");
        expect(outcome.kind === "failed" && outcome.reason).toContain("nothing was changed");
        expect(steps.slice(-2)).toEqual([`swap ${launcherPath} → ${launcherStaged}`, `swap ${launcherPrevious} → ${launcherPath}`]);
        expect(steps).not.toContain(`swap ${agentPath} → ${previous}`);
    });

    it("touches neither when either download fails", async () => {
        const { steps, exec } = scripted({
            withLauncher: true,
            fetchTo: async (url) => (url.includes("intentic-launch") ? Promise.reject(new Error("socket hang up")) : undefined),
        });
        expect((await upgrade(exec, "1.0.0")).kind).toBe("failed");
        expect(steps.some((step) => step.startsWith("swap"))).toBe(false);
    });
});

// A binary can land without the agent noticing (a re-run, a copy dropped in), and the agent keeps its started build.
describe("runUpgrade reconciles the running agent", () => {
    it("restarts an agent that is behind the installed binary, without downloading anything", async () => {
        const { steps, exec } = scripted({ running: "0.9.0", came: TARGET });
        expect(await upgrade(exec, TARGET)).toEqual({ kind: "restarted", from: "0.9.0", to: TARGET });
        expect(steps).toEqual(["restart"]);
    });

    it("leaves an agent already on the installed build strictly alone", async () => {
        const { steps, exec } = scripted({ running: TARGET });
        expect(await upgrade(exec, TARGET)).toEqual({ kind: "current", version: TARGET });
        expect(steps).toEqual([]);
    });

    it("starts nothing when no agent is running at all", async () => {
        const { steps, exec } = scripted({ running: undefined });
        expect(await upgrade(exec, TARGET)).toEqual({ kind: "current", version: TARGET });
        expect(steps).toEqual([]);
    });

    it("says which build is still serving when the restart doesn't take", async () => {
        const { exec } = scripted({ running: "0.9.0", came: "0.9.0" });
        const outcome = await upgrade(exec, TARGET);
        expect(outcome).toEqual({ kind: "agent-behind", installed: TARGET, running: "0.9.0" });
        expect(upgradeMessage(outcome)).toContain("is running 0.9.0");
        expect(upgradeStop(outcome).fix).toBe("intentic-machine run");
    });

    it("says nothing came back when the restart leaves the machine unserved", async () => {
        const { exec } = scripted({ running: "0.9.0", came: undefined });
        const outcome = await upgrade(exec, TARGET);
        expect(outcome).toEqual({ kind: "agent-behind", installed: TARGET });
        expect(upgradeMessage(outcome)).toContain("did not come back up");
        expect(upgradeStop(outcome).fix).toBe("intentic-machine run");
    });
});

// Upgrade is a direction: a machine already past the release asked for keeps what it stands on.
describe("runUpgrade never moves a machine backwards", () => {
    it("declines a release older than the one installed, downloading nothing", async () => {
        const { steps, exec } = scripted({ running: "2.5.0" });
        expect(await upgrade(exec, "2.5.0", TARGET)).toEqual({ kind: "current", version: "2.5.0" });
        expect(steps).toEqual([]);
    });

    // A from-source build carries the dev sentinel, which every release outranks numerically.
    it("leaves a build made from source alone, and says how to replace it on purpose", async () => {
        const { steps, exec } = scripted();
        const outcome = await upgrade(exec, "0.0.0");
        expect(outcome.kind).toBe("current");
        expect(outcome.kind === "current" && outcome.later).toEqual([`replace it with the published ${TARGET}`, "intentic-machine upgrade --force"]);
        expect(steps).toEqual([]);
    });

    it("replaces a build made from source when asked to", async () => {
        const { exec } = scripted();
        expect(await upgrade(exec, "0.0.0", TARGET, true)).toEqual({ kind: "upgraded", from: "0.0.0", to: TARGET });
    });

    // omen kept a test build for four weeks of releases (2026-10-15 to 11-10): a source build holds a machine for a week.
    it("puts the release back over a build made from source once that build is a week old", async () => {
        const { steps, exec } = scripted({ installedAgeMs: async () => await Promise.resolve(SOURCE_BUILD_LEASE_MS) });
        expect(await upgrade(exec, "0.0.0")).toEqual({ kind: "upgraded", from: "0.0.0", to: TARGET });
        expect(steps[0]).toBe(`fetch ${agentAssetUrl(TARGET)} → ${staged}`);
    });

    it("says when a build made from source younger than a week takes releases again", async () => {
        const { steps, exec } = scripted({ installedAgeMs: async () => await Promise.resolve(SOURCE_BUILD_LEASE_MS - 2 * 24 * 60 * 60_000) });
        const outcome = await upgrade(exec, "0.0.0");
        expect(outcome.kind === "current" && outcome.note).toContain("in 2 days");
        expect(steps).toEqual([]);
    });

    it("leaves a build made from source whose age cannot be read alone", async () => {
        const { steps, exec } = scripted({ installedAgeMs: async () => await Promise.resolve(undefined) });
        expect((await upgrade(exec, "0.0.0")).kind).toBe("current");
        expect(steps).toEqual([]);
    });
});
