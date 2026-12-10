import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plural } from "@intentic/base/format";
import { stopProcessTree } from "@intentic/base/process";
import { explain, homeDir } from "@intentic/local-agent";
import {
    type DeviceSandbox,
    icForgetShapeArgs,
    icPowerArgs,
    icShapeArgs,
    type SandboxResourcesAsk,
    type SandboxShapeFields,
    type SandboxShapeWhen,
} from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { assertScope } from "../policy.js";
import { ensureCurrentIc, icCandidates } from "./ic-binary.js";
import { aroundIcRun } from "./listing/ic-readings.js";
import { inFlightMarks } from "../sandbox-rounds/in-flight.js";
import { liveNow, restartedInstead } from "./shape-now.js";
import { findIn } from "./listing/find-sandbox.js";
import { fleet } from "./listing/sandbox-fleet.js";
import { listingAnswer, movedAway } from "./listing/moved-away.js";

export { findIn };

// The Intentic sandboxes running on this machine. A sandbox can't see its siblings itself (its docker socket
// isn't mounted), so this is the only place "what runs here, start that one back up" can be answered. Scopes
// split by what the action does: listing is a way of seeing (either grant), every verb that changes something
// takes `sandboxes`. Every verb runs through the `ic` CLI rather than being reimplemented: ic owns what runs and
// what should run after the next restart, and this file is a caller of it, one implementation for every door.

export { fleet, fleetFrom } from "./listing/sandbox-fleet.js";

// Which slugs an `ic` flow is touching right now, in this process. The background rounds (auto-prepare, the daily
// backup, the probation watch) read it so a timer never starts work under an update someone is watching stream. Only
// advisory: a person's click never waits on the timer's work, and the flows race benignly.
const flows = inFlightMarks();
export const icInFlight: ReadonlySet<string> = flows.slugs;

// The subset of those flows that move a container (every one but a prepare, a shape saved for later and its forget):
// what an agent restart must not land in the middle of. A separate process's upgrade cannot see this set, and reads
// ic's own verdict on the cutover instead (`ic sandbox swaps`, ic-swaps.ts).
const swaps = inFlightMarks();
export const icSwapsInFlight: ReadonlySet<string> = swaps.slugs;

// Marks one flow on `slug` in both sets it belongs to until the returned release runs. Counted per flow, so two flows
// overlapping on one slug keep it marked until the second ends; the release is safe to call twice.
export const holdIcFlow = (slug: string, { moves }: { readonly moves: boolean }): (() => void) => {
    const releaseFlow = flows.hold(slug);
    const releaseSwap = moves ? swaps.hold(slug) : undefined;
    return () => {
        releaseFlow();
        releaseSwap?.();
    };
};

// The answer is the JSON itself: the daemon's Devices view reads it verbatim (device-reports.ts), and a model
// reads keys as well as prose. Asked with `movedAway` (2026-12-09, a daemon that puts `Device.movedAway` on the row), it
// is `{ sandboxes, movedAway }`, the copies this machine keeps of sandboxes that moved away beside them; `movedAway` is
// left out when this machine's ic cannot say. Asked without, the bare list, as every daemon before it reads.
export const ListSandboxesInputSchema = z.object({
    movedAway: z
        .boolean()
        .optional()
        .describe(
            "Also say the stopped copies this device keeps of sandboxes that moved to another computer (slug, name, where to, when, until when, size): the answer is then { sandboxes, movedAway }. The daemon sets this; leave it out for the plain list.",
        ),
});

export const listSandboxes = async (scopes: DeviceScopes, { movedAway: withMovedAway = false }: z.infer<typeof ListSandboxesInputSchema> = {}): Promise<string> => {
    if (scopes.shell !== "on") {
        assertScope(scopes, "sandboxes");
    }
    // allow(silent-catch): the kept copies only annotate the listing; an ic that cannot say them still lists its sandboxes
    const [sandboxes, kept] = await Promise.all([fleet(), withMovedAway ? movedAway().catch(() => undefined) : undefined]);
    return JSON.stringify(listingAnswer(sandboxes, withMovedAway, kept), undefined, 2);
};

// The ops themselves, in the one place that spells them: the MCP tool advertises this schema to the model and
// checks an arriving call against it.
// `sleep` is a stop the machine undoes by itself: ic records it asleep, and the next visit to its page starts it again.
export const SandboxOpSchema = z.enum(["start", "stop", "restart", "sleep"]);
export type SandboxOp = z.infer<typeof SandboxOpSchema>;

const find = async (slug: string): Promise<DeviceSandbox> => findIn(await fleet(), slug);

// Start, stop or restart, through ic: it powers the tunnel sidecar with its sandbox (down first, up last), and a start
// or restart with a shape saved for the next restart is the recreate that applies it.
export const manageSandbox = async (
    op: SandboxOp,
    given: string,
    scopes: DeviceScopes,
    onLine: (line: string) => void = () => {},
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const target = await find(given);
    const slug = target.slug;
    const run = await icFlow(slug, icPowerArgs(op, slug), onLine, { moves: true });
    if (run.code !== 0) {
        throw new Error(`That ${op} failed on this device.\n\n${run.output}`);
    }
    if (op === "sleep") {
        return `Put sandbox "${slug}" to sleep. It starts again by itself when somebody opens it.`;
    }
    const verb = { start: "Started", stop: "Stopped", restart: "Restarted" }[op];
    const applied = op !== "stop" && target.resources?.desired !== undefined;
    return `${verb} sandbox "${slug}"${applied ? " with the shape saved for its next restart. Its files and its history were kept" : ""}.`;
};

// ---- the flows that run `ic` ----

// A swap is not a delete: update/rollback move the container onto another image and rebuild re-applies the
// owner-approved overlay, all keeping /work and /history. `prepare` runs the same flow but stops before the
// container is touched, so the update that follows is a restart rather than a wait. `apply` (2026-12-09) builds what
// rebuild builds and puts it into the running container without a restart, when the change only adds steps; ic refuses
// anything else with its reason, and rebuild stays the way.
export const SandboxSwapSchema = z.enum(["prepare", "update", "rebuild", "apply", "rollback"]);
export type SandboxSwap = z.infer<typeof SandboxSwapSchema>;

// The argv for each swap: `rebuild` takes the approved overlay's digest as a required second positional (the
// trust anchor), while update and rollback take the slug alone. An argument in the wrong position binds to a
// different parameter and fails silently, much later, as something else. `to` is rollback's alone: a version or pinned
// image from the sandbox's `rollbackTargets` to go back to instead of the previous one, refused on any other swap
// rather than dropped, since a swap carried out without it would be a different swap.
export const icSwapArgs = (swap: SandboxSwap, slug: string, hash: string | undefined, to?: string): string[] => {
    if (to !== undefined && swap !== "rollback") {
        throw new Error(`"to" names a version to go back to, which only a rollback takes, not ${swap}.`);
    }
    if (swap === "rebuild" || swap === "apply") {
        if (hash === undefined || hash === "") {
            throw new Error(`"hash" is required to ${swap}: it is the digest of the overlay the owner approved.`);
        }
        return ["sandbox", swap, slug, hash];
    }
    return to === undefined ? ["sandbox", swap, slug] : ["sandbox", swap, slug, "--to", to];
};

// Removal confirms itself: there is no terminal on this end, so `ic`'s own "are you sure" would hang forever.
// Consent happened in the browser, on a card that named what is lost.
export const icRemoveArgs = (slug: string): string[] => ["sandbox", "remove", slug, "-y"];

// One argv for both claim-redeeming ops, because `ic sandbox connect` IS both: a claim minted for a row this machine
// already runs reconnects it, and a claim minted for a fresh row builds that sandbox here. What differs is which row
// the claim was minted for, which is decided on the platform and is nothing this side can see, and whether ic may
// replace a sandbox it finds under that name: only a reconnect says so, and ic refuses one that exists otherwise.
export const icConnectArgs = (setupCode: string | undefined, op: "create" | "reconnect"): string[] => {
    if (setupCode === undefined || setupCode.trim() === "") {
        throw new Error(`"setupCode" is required: it is the claim carrying the values this sandbox is missing.`);
    }
    // No slug in argv: ic derives it from the claim, and a second spelling would build a second sandbox.
    // -y: there is no terminal to answer ic's other-sandboxes prompt.
    // --replace: the owner confirmed reinstalling this sandbox in the browser; ic keeps what it was set up as.
    // `--` before the code: it is a positional, and a code beginning with a hyphen would otherwise parse as a flag.
    return ["sandbox", "connect", "-y", ...(op === "reconnect" ? ["--replace"] : []), "--", setupCode.trim()];
};

// A claim is redeemable only on the platform that minted it; host.docker.internal is a container's name for this machine.
export const icConnectEnv = (platformUrl: string | undefined): { readonly PLATFORM_URL: string } => {
    if (platformUrl === undefined || platformUrl.trim() === "") {
        throw new Error(`"platformUrl" is required: a setup code is redeemable only on the platform that minted it.`);
    }
    const url = new URL(platformUrl.trim());
    if (url.hostname === "host.docker.internal") {
        url.hostname = "localhost";
    }
    // ic appends `/setup/claim` itself, so a trailing slash would double it.
    return { PLATFORM_URL: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
};

// The parent sandbox's shape, riding along on runner-up so the container starts as its twin: a settings-only
// definition, and the approved overlay pinned to its hash. All optional, and file-based because the overlay is
// a Dockerfile and the definition is TOML, neither of which belongs on a command line.
export interface RunnerShapeFiles {
    readonly definitionFile?: string;
    readonly overlayFile?: string;
    readonly environmentHash?: string;
}

// The argv for the two runner ops (a sandbox-image container that belongs to a parent sandbox rather than a
// person). The pairing is single-use and short-lived; an argv that dropped it produces a container that boots,
// dials, is refused, and looks like a network problem.
export const icRunnerArgs = (
    op: "runner-up" | "runner-remove",
    name: string,
    parentUrl: string | undefined,
    pair: string | undefined,
    shape: RunnerShapeFiles = {},
): string[] => {
    if (op === "runner-remove") {
        return ["runner", "remove", name, "-y"];
    }
    if (parentUrl === undefined || parentUrl === "" || pair === undefined || pair === "") {
        throw new Error(
            `starting a runner needs the parent sandbox's address and a pairing, and this request carried ${parentUrl ? "no pairing" : "neither"}.`,
        );
    }
    // Both or neither, `ic`'s own rule restated where the argv is built: the hash is the trust anchor for the
    // overlay bytes.
    if ((shape.overlayFile === undefined) !== (shape.environmentHash === undefined)) {
        throw new Error(
            `an overlay travels with the hash that pins it, and this request carried ${shape.overlayFile === undefined ? "only the hash" : "only the overlay"}.`,
        );
    }
    return [
        "runner",
        "up",
        parentUrl,
        "--pair",
        pair,
        "--name",
        name,
        ...(shape.definitionFile === undefined ? [] : ["--definition-file", shape.definitionFile]),
        ...(shape.overlayFile === undefined || shape.environmentHash === undefined
            ? []
            : ["--overlay-file", shape.overlayFile, "--environment-hash", shape.environmentHash]),
    ];
};

// Start or remove a runner on this device. Both ride the `sandboxes` switch, removal included: a runner's
// /work is a mirror of the parent's git, so what dies with it is a checkout the parent can hand back, unlike a
// person's sandbox.
export const runnerFlow = async (
    op: "runner-up" | "runner-remove",
    name: string,
    parentUrl: string | undefined,
    pair: string | undefined,
    shape: { definition?: string; overlay?: string; overlayHash?: string },
    scopes: DeviceScopes,
    onLine: (line: string) => void,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    // The definition and overlay arrive as text on the flow and reach `ic` as files: a Dockerfile on a command line
    // is unreadable in every log that quotes it, and the hash check `ic` runs wants bytes on disk anyway. A private
    // temp dir per flow, removed when the run ends either way.
    const dir =
        op === "runner-up" && (shape.definition !== undefined || shape.overlay !== undefined)
            ? await mkdtemp(join(tmpdir(), "intentic-runner-"))
            : undefined;
    try {
        const withDefinition = dir !== undefined && shape.definition !== undefined;
        const withOverlay = dir !== undefined && shape.overlay !== undefined;
        if (withDefinition) {
            await writeFile(join(dir, "sandbox.toml"), shape.definition ?? "", "utf8");
        }
        if (withOverlay) {
            await writeFile(join(dir, "overlay.Dockerfile"), shape.overlay ?? "", "utf8");
        }
        const files: RunnerShapeFiles = {
            ...(withDefinition ? { definitionFile: join(dir, "sandbox.toml") } : {}),
            ...(withOverlay ? { overlayFile: join(dir, "overlay.Dockerfile") } : {}),
            ...(withOverlay && shape.overlayHash !== undefined ? { environmentHash: shape.overlayHash } : {}),
        };
        // Built first, so a request missing its pairing (or an overlay missing its hash) is refused before anything is
        // spawned.
        const args = icRunnerArgs(op, name, parentUrl, pair, files);
        // Held for its length, so the keeper's runner round (runner-keeper.ts) never starts one being set up or removed.
        const release = holdIcFlow(`runner-${name}`, { moves: true });
        const { code, output } = await runIc(args, onLine).finally(release);
        if (code !== 0) {
            throw new Error(`That runner ${op === "runner-up" ? "start" : "removal"} failed on this device.\n\n${output}`);
        }
        return op === "runner-up"
            ? `Runner "${name}" is up on this device and pairing with the sandbox that asked for it.`
            : `Removed runner "${name}". Its work lives in the parent sandbox's git, so nothing was lost with it.`;
    } finally {
        if (dir !== undefined) {
            await rm(dir, { recursive: true, force: true });
        }
    }
};

// One stream's chunks back into its lines. A pipe hands over whatever it has, so a chunk may end mid-line: the tail is
// held until its newline arrives (or the stream ends), and a blank line is a line like any other, since a log's
// spacing is part of what it says. Only the empty remainder after a final newline is not a line. Pure, so the
// boundaries are asserted without a child.
export interface LineSplitter {
    readonly push: (chunk: string) => void;
    readonly end: () => void;
}
export const lineSplitter = (onLine: (line: string) => void): LineSplitter => {
    let partial = "";
    return {
        push: (chunk) => {
            const parts = (partial + chunk).split(/\r?\n/);
            partial = parts.pop() ?? "";
            for (const line of parts) {
                onLine(line);
            }
        },
        end: () => {
            // A CR the chunk boundary split from its LF.
            const last = partial.replace(/\r$/, "");
            partial = "";
            if (last !== "") {
                onLine(last);
            }
        },
    };
};

// What one `ic` run answered: its exit code, every line it printed on either stream, and whether it outlived the
// deadline its caller gave it and was stopped.
export interface IcRun {
    readonly code: number;
    readonly output: string;
    readonly timedOut?: boolean;
}

// A deadline in the words a log line says it in.
export const spanOf = (ms: number): string => (ms >= 60_000 ? plural(Math.round(ms / 60_000), "minute") : plural(Math.round(ms / 1_000), "second"));

// How long a stopped run's process group has to leave after SIGTERM before it is killed outright.
const STOP_GRACE_MS = 10_000;

// Ends a run that outlived its deadline, with whatever it started: its process group on POSIX (it leads one, below), its
// process tree on Windows, asked first there too (a Ctrl-Break on its console, @intentic/base windows-stop.ts) and forced
// after the same grace.
const stopRun = (child: ChildProcess): void => {
    void stopProcessTree(child, STOP_GRACE_MS);
};

// One long child process, narrated as it goes. Every line is handed to `onLine` the moment it arrives, and the same
// lines are collected into the answer a caller reports at the end. Both streams go to one place: `ic` writes progress
// to stdout and diagnostics to stderr. `missing` is ENOENT alone — the program isn't there — which the caller answers
// for, since only it knows what was supposed to be at that path.
// On POSIX the child gets a process group of its own: a signal meant for the agent's group (a supervisor stopping it, a
// terminal's Ctrl-C) never reaches an ic that has parked a container and not yet started its replacement. Nothing here
// ever kills it either, when the link or request that asked goes away: the swap finishes, and the probation watch
// judges it. The one exception is a `deadlineMs` its caller set, which only a background round does (the keeper's fix,
// where a Docker Desktop that never comes up must not hold every later round): past it the run is stopped and answers
// `timedOut`. Windows has no groups to leave, and a detached child there would get a console window.
// `input`, when a caller has one, is written to ic's stdin and the stream ended, so ic reads it to its end: the way a
// secret reaches it (a Wi-Fi password, `--password-stdin`), since a command line is readable by anyone on the machine.
// Without it ic's stdin is left as it always was.
const runStreamed = (
    binary: string,
    args: readonly string[],
    onLine: (line: string) => void,
    env: Readonly<Record<string, string>>,
    { deadlineMs, input }: { readonly deadlineMs: number | undefined; readonly input: string | undefined },
): Promise<IcRun | "missing"> => {
    const lines: string[] = [];
    const take = (line: string): void => {
        lines.push(line);
        onLine(line);
    };
    // One splitter per stream: the two interleave, and a partial line belongs to the stream that began it.
    const out = lineSplitter(take);
    const err = lineSplitter(take);
    const flush = (): void => {
        out.end();
        err.end();
    };
    return new Promise((resolve) => {
        const child = spawn(binary, [...args], { windowsHide: true, env: { ...process.env, ...env }, detached: process.platform !== "win32" });
        if (input !== undefined) {
            // An ic that exits without reading it (one too old to know the flag) is answered by its exit code, not by
            // an EPIPE thrown here.
            child.stdin.on("error", () => undefined);
            child.stdin.end(input);
        }
        let missing = false;
        let timedOut = false;
        const deadline =
            deadlineMs === undefined
                ? undefined
                : setTimeout(() => {
                      timedOut = true;
                      stopRun(child);
                  }, deadlineMs);
        const answer = (code: number): IcRun => {
            clearTimeout(deadline);
            if (timedOut) {
                lines.push(`ic did not finish within ${spanOf(deadlineMs ?? 0)} and was stopped.`);
            }
            return timedOut ? { code, output: lines.join("\n"), timedOut } : { code, output: lines.join("\n") };
        };
        child.stdout.setEncoding("utf8").on("data", out.push);
        child.stderr.setEncoding("utf8").on("data", err.push);
        // Any error other than ENOENT is a real failure and is reported as the run's own.
        child.on("error", (error: NodeJS.ErrnoException) => {
            missing = error.code === "ENOENT";
            flush();
            if (!missing) {
                take(String(error.message));
            }
            clearTimeout(deadline);
            resolve(missing ? "missing" : answer(1));
        });
        child.on("close", (code) => {
            flush();
            resolve(missing ? "missing" : answer(code ?? 1));
        });
    });
};

// An `ic` run, over the install locations in order: ENOENT means that candidate is not installed, so the next one is
// tried rather than the run being failed. Exported for the auto-prepare tick. `deadlineMs` bounds a background round's
// run (see runStreamed); every flow a person or a sandbox asked for leaves it unset. `input` goes to ic's stdin (see
// runStreamed), never into its argv or a line of any log.
export const runIc = async (
    args: readonly string[],
    onLine: (line: string) => void,
    env: Readonly<Record<string, string>> = {},
    { deadlineMs, input }: { readonly deadlineMs?: number | undefined; readonly input?: string | undefined } = {},
): Promise<IcRun> => {
    await ensureCurrentIc();
    return await aroundIcRun(args, async () => await runFirstIc(args, onLine, env, { deadlineMs, input }));
};

const runFirstIc = async (
    args: readonly string[],
    onLine: (line: string) => void,
    env: Readonly<Record<string, string>>,
    { deadlineMs, input }: { readonly deadlineMs?: number | undefined; readonly input?: string | undefined },
): Promise<IcRun> => {
    const candidates = icCandidates(process.platform, homeDir());
    for (const [index, binary] of candidates.entries()) {
        const attempt = await runStreamed(binary, args, onLine, env, { deadlineMs, input });
        if (attempt !== "missing") {
            return attempt;
        }
        if (index === candidates.length - 1) {
            throw new Error(
                "This device has no `ic` command, so its sandboxes can't be updated or removed from here. Re-run the sandbox's install command on it to get one.",
            );
        }
    }
    // Unreachable: the agent either returns a run or throws on the last candidate.
    throw new Error("no ic candidate was tried");
};

// The same `ic`, run in a person's own terminal (`intentic-machine sandbox …`): its streams are the terminal's, so its
// prompts, colours and JSON reach them untouched, and it stays in the terminal's process group, where Ctrl-C belongs to
// the person watching. Answers ic's exit code.
export const runIcAttached = async (args: readonly string[]): Promise<number> => {
    await ensureCurrentIc();
    return await aroundIcRun(args, async () => await runFirstIcAttached(args));
};

const runFirstIcAttached = async (args: readonly string[]): Promise<number> => {
    const candidates = icCandidates(process.platform, homeDir());
    for (const [index, binary] of candidates.entries()) {
        // candidates are tried in order; ENOENT means try the next
        const code = await new Promise<number | "missing">((resolve, reject) => {
            const child = spawn(binary, [...args], { stdio: "inherit", windowsHide: true });
            child.once("error", (error: NodeJS.ErrnoException) => {
                // A binary that is there and will not start is this run's stop (cli-ui.ts), said in its own words.
                if (error.code === "ENOENT") {
                    resolve("missing");
                } else {
                    reject(error);
                }
            });
            child.once("close", (exit) => resolve(exit ?? 1));
        });
        if (code !== "missing") {
            return code;
        }
        if (index === candidates.length - 1) {
            throw new Error(explain("This device has no ic command.", "no ic was found where this agent installs it.", "run a sandbox's install command on this device again."));
        }
    }
    throw new Error("no ic candidate was tried");
};

// One `ic` run on one slug, marked in flight for its whole length so the background rounds never start work under it,
// and, when it `moves` a container, so this agent does not restart under it either (tools/agent.ts, auto-upgrade.ts).
export const icFlow = async (
    slug: string,
    args: readonly string[],
    onLine: (line: string) => void,
    { env = {}, moves, input }: { readonly env?: Readonly<Record<string, string>>; readonly moves: boolean; readonly input?: string | undefined },
): Promise<{ code: number; output: string }> => {
    const release = holdIcFlow(slug, { moves });
    try {
        return await runIc(args, onLine, env, { input });
    } finally {
        release();
    }
};

// `prepare` under the unattended rules, the one argv the background tick (sandbox-rounds/auto-prepare.ts) and the
// `prepare-background` op both run: nobody pressed anything, so ic skips a pinned sandbox and the version it went back
// from, and treats low disk as "not now". Dropping `--auto` would run the attended flow's judgement calls unattended.
export const icBackgroundPrepareArgs = (slug: string): string[] => ["sandbox", "prepare", slug, "--auto"];

// The update card's own nudge when it opens: the download the background tick would run within the next few hours, run
// now. It answers with ic's last line (downloaded, already current, or skipped and why), since unlike an attended
// prepare every one of those is a fine ending; only ic failing outright is an error.
export const prepareInBackground = async (given: string, scopes: DeviceScopes, onLine: (line: string) => void): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const { slug } = await find(given);
    const { code, output } = await icFlow(slug, icBackgroundPrepareArgs(slug), onLine, { moves: false });
    if (code !== 0) {
        throw new Error(`The background download for "${slug}" failed on this device.\n\n${output}`);
    }
    return output.split(/\r?\n/).findLast((line) => line.trim() !== ``) ?? `Nothing to download for "${slug}" right now.`;
};

export const swapResult = (swap: SandboxSwap, slug: string, output: string, to?: string): string => {
    if (swap === "update" && output.includes("no newer sandbox image is available yet")) {
        return `Sandbox "${slug}" is already up to date. Nothing was restarted.`;
    }
    if (swap === "prepare") {
        return `The next update for "${slug}" is downloaded and built. Applying it is now a short restart.`;
    }
    if (swap === "apply") {
        return `Applied the approved environment to sandbox "${slug}" without a restart. Programs started from now on see it; terminals already open keep their old environment variables.`;
    }
    const verb = { update: "Updated", rebuild: "Rebuilt", rollback: to === undefined ? "Rolled back" : `Rolled back to ${to}` }[swap];
    return `${verb} sandbox "${slug}". Its files and its history were kept.`;
};

export const swapSandbox = async (
    swap: SandboxSwap,
    given: string,
    hash: string | undefined,
    scopes: DeviceScopes,
    onLine: (line: string) => void,
    to?: string,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    // Built before the fleet is read, so a rebuild with no digest is refused instantly rather than after a docker
    // round trip.
    icSwapArgs(swap, given, hash, to);
    const { slug } = await find(given);
    const args = icSwapArgs(swap, slug, hash, to);
    // A prepare and a live apply leave the container where it is, so neither holds an agent restart back.
    const { code, output } = await icFlow(slug, args, onLine, { moves: swap !== "prepare" && swap !== "apply" });
    if (code !== 0) {
        throw new Error(`That ${swap} failed on this device.\n\n${output}`);
    }
    return swapResult(swap, slug, output, to);
};

// Set a sandbox's shape, now or for its next restart, over the same `ic` door as the swaps. Rides `sandboxes`, not the
// removal switch, since every value it changes is undone by the next one. The shape is a closed form (two caps, a swap
// bound, two switches) rather than flags, so nothing reaches ic as text; a field left out keeps what ic has for it.
export const shapeSandbox = async (
    given: string,
    fields: SandboxShapeFields,
    when: SandboxShapeWhen,
    scopes: DeviceScopes,
    onLine: (line: string) => void,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    if (Object.values(fields).every((value) => value === undefined)) {
        throw new Error("A shape has to set something: a memory or CPU cap, a swap bound, or a privileged/GPU switch. To apply what is saved, restart the sandbox.");
    }
    const box = await find(given);
    const slug = box.slug;
    const run = await icFlow(slug, icShapeArgs(slug, fields, when), onLine, { moves: when === "now" });
    if (run.code !== 0) {
        throw new Error(`That shape was not ${when === "now" ? "applied" : "saved"} on this device.\n\n${run.output}`);
    }
    // The memory, the CPUs and the swap changed now are applied without a restart (ic's sandbox/desired.rs): said in ic's
    // own words, which name what is in force, rather than claiming a restart that did not happen. Unless ic says it
    // restarted instead (a memory cap below what the sandbox uses, docker refusing), which is then the answer below.
    if (when === "now" && liveNow(box, fields) && !restartedInstead(run.output)) {
        return run.output.trim() === "" ? `Changed the shape of sandbox "${slug}". Nothing was restarted.` : run.output.trim();
    }
    return when === "now"
        ? `Reshaped sandbox "${slug}". Its files and its history were kept, and the new shape survives every later update.`
        : `Saved for the next restart of "${slug}" through ic (Restart, Start, an update, a rollback or a rebuild). It keeps running as it is until then.`;
};

export const forgetShape = async (given: string, scopes: DeviceScopes, onLine: (line: string) => void): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const { slug } = await find(given);
    const run = await icFlow(slug, icForgetShapeArgs(slug), onLine, { moves: false });
    if (run.code !== 0) {
        throw new Error(`That could not be forgotten on this device.\n\n${run.output}`);
    }
    return `Nothing is saved for the next restart of "${slug}" any more. It keeps running as it is.`;
};

// The OLD `reshape` op, kept one release for pages served by sandboxes older than `set-shape`, carried out through the
// same `ic sandbox shape` argv as `set-shape` (the contract's `icShapeArgs`) so there is one spelling of the shape
// flags: a delta now is a shape now, a delta with `later` a shape for the next restart, an empty `later` the forget,
// and an empty delta now the restart that applies what is saved. Pure, so the mapping is asserted without an ic.
export type OlderResizePlan =
    | { readonly kind: "shape"; readonly fields: SandboxShapeFields; readonly when: SandboxShapeWhen }
    | { readonly kind: "forget" }
    | { readonly kind: "apply-saved" };
export const olderResizePlan = (ask: SandboxResourcesAsk | undefined, later: boolean): OlderResizePlan => {
    const fields: SandboxShapeFields = ask ?? {};
    const empty = Object.values(fields).every((value) => value === undefined);
    if (empty) {
        return later ? { kind: "forget" } : { kind: "apply-saved" };
    }
    return { kind: "shape", fields, when: later ? "nextRestart" : "now" };
};

export const reshapeSandbox = async (
    slug: string,
    ask: SandboxResourcesAsk | undefined,
    scopes: DeviceScopes,
    onLine: (line: string) => void,
    { later = false }: { readonly later?: boolean | undefined } = {},
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const plan = olderResizePlan(ask, later);
    if (plan.kind === "shape") {
        return await shapeSandbox(slug, plan.fields, plan.when, scopes, onLine);
    }
    if (plan.kind === "forget") {
        return await forgetShape(slug, scopes, onLine);
    }
    // ic's old bare reshape refused when nothing was saved; a restart would not, so the refusal is kept here.
    if ((await find(slug)).resources?.desired === undefined) {
        throw new Error(`Nothing is saved for the next restart of "${slug}", so there is nothing to apply.`);
    }
    return await manageSandbox("restart", slug, scopes, onLine);
};

export const reconnectSandbox = async (
    given: string,
    setupCode: string | undefined,
    platformUrl: string | undefined,
    scopes: DeviceScopes,
    onLine: (line: string) => void,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const args = icConnectArgs(setupCode, "reconnect");
    const env = icConnectEnv(platformUrl);
    // find(slug) first: redeeming the claim for a slug not on this machine would burn it for nothing.
    const { slug } = await find(given);
    const run = await icFlow(slug, args, onLine, { env, moves: true });
    if (run.code !== 0) {
        throw new Error(`That reconnect failed on this device.\n\n${run.output}`);
    }
    return `Reconnected sandbox "${slug}". Its files, history, logins and settings were kept, and it now has what it was missing.`;
};

// A sandbox this machine does not run yet, from a claim minted for a row that has never been anywhere. The same `ic`
// flow as a reconnect and the OPPOSITE precondition: `slug` is the name the claim will produce (the first label of the
// hostname the platform minted), so a container already answering to it means the claim would recreate somebody else's
// sandbox — refused here, before the code is spent, because a setup code is single-use and burning one costs the
// caller a whole round trip to the platform.
export const createSandbox = async (
    slug: string,
    setupCode: string | undefined,
    platformUrl: string | undefined,
    scopes: DeviceScopes,
    onLine: (line: string) => void,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const args = icConnectArgs(setupCode, "create");
    const env = icConnectEnv(platformUrl);
    if ((await fleet()).some((box) => box.slug === slug)) {
        throw new Error(`This device already runs a sandbox called "${slug}". Nothing was created and the setup code was not spent.`);
    }
    const run = await icFlow(slug, args, onLine, { env, moves: true });
    if (run.code !== 0) {
        throw new Error(`That sandbox could not be created on this device.\n\n${run.output}`);
    }
    return `Created sandbox "${slug}" on this device.`;
};

// Rides `sandboxes` like every other verb: a fleet nobody may delete from is one the owner can't clean up. The
// data outlives this by a week (`ic sandbox restore`), but the interruption does not, so the confirmation is
// still the caller's job.
//
// IDEMPOTENT: asking twice is the same as asking once. No `find(slug)` first, unlike the other verbs: the fleet lists
// only what is not yet removed, so a retry after a removal whose answer never arrived (the stream dropped, the browser
// gave up waiting) would be refused as "no such sandbox" while the sandbox sat in the trash. ic knows its own trash:
// it says a sandbox already put away is already removed and exits 0, and still refuses a name it has never had.
export const removeSandbox = async (slug: string, scopes: DeviceScopes, onLine: (line: string) => void): Promise<string> => {
    assertScope(scopes, "sandboxes");
    // What find() used to guarantee for free: a name ic will read as its positional and never as a flag.
    if (!ADDRESSABLE_SLUG.test(slug)) {
        throw new Error(`"${slug}" is not a sandbox slug; list_sandboxes names them.`);
    }
    const run = await icFlow(slug, icRemoveArgs(slug), onLine, { moves: true });
    if (run.code !== 0) {
        throw new Error(`That removal failed on this device.\n\n${run.output}`);
    }
    return removalResult(slug, run.output);
};

/** The sentence a removal answers with: an earlier removal that already put it away is said as that. Pure. */
export const removalResult = (slug: string, output: string): string =>
    output.includes(`${slug} is already removed`)
        ? `Sandbox "${slug}" was already removed from this device. Its files and its history are kept until its week is up — 'ic sandbox restore ${slug}' on this device brings it back.`
        : `Removed sandbox "${slug}". Its files and its history are kept for a week — 'ic sandbox restore ${slug}' on this device brings it back.`;

// What `diagnose_sandbox` and `inspect_sandbox` may name: a container name's characters, never starting with the dash ic would
// read as a flag.
export const ADDRESSABLE_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

// A doctor probes a handful of addresses, each bounded by ic; past this it is hung, and a model is waiting.
const DOCTOR_DEADLINE_MS = 2 * 60_000;

export const icDoctorArgs = (slug: string): string[] => {
    if (!ADDRESSABLE_SLUG.test(slug)) {
        throw new Error(`"${slug}" is not a sandbox slug; list_sandboxes names them.`);
    }
    return ["sandbox", "doctor", slug, "--json"];
};

// Every link of one sandbox's reachability chain (Docker, its container, its daemon, its registration, the tunnel),
// checked by `ic sandbox doctor --json` and answered in ic's own words and JSON. Read-only, and gated like the logs. No
// `find` first: this is asked most while Docker is down, when the listing cannot answer, and ic refuses a slug it does
// not know itself. A doctor that found something broken exits non-zero with its report, which is still the answer; one
// that printed no JSON at all is an ic from before `doctor --json`, said as a failure with ic's own words.
export const diagnoseSandbox = async (slug: string, scopes: DeviceScopes): Promise<string> => {
    if (scopes.shell !== "on") {
        assertScope(scopes, "sandboxes");
    }
    const run = await runIc(icDoctorArgs(slug), () => {}, {}, { deadlineMs: DOCTOR_DEADLINE_MS });
    if (run.code !== 0 && !run.output.includes("{")) {
        throw new Error(`"${slug}" could not be diagnosed on this device.\n\n${run.output}`);
    }
    return run.output;
};

// How many lines of a container's log to answer with by default, and the ceiling. A log is read to find out why
// something is wrong, so the tail matters; the cap exists because the answer crosses a WebSocket that also
// carries everything else the machine is doing. Both are exported so the MCP tool's schema is built from the
// same numbers it is enforced by.
export const DEFAULT_LOG_LINES = 200;
export const MAX_LOG_LINES = 2_000;

// The container's own log, gated like `list_sandboxes` since it's a way of seeing what you already manage, read
// through `ic sandbox logs` like every other verb here: both streams, since a container that died wrote its reason to
// stderr. Possibly empty, since the two readers phrase "it has said nothing" differently.
const readLogs = async (given: string, lines: number, scopes: DeviceScopes): Promise<string> => {
    if (scopes.shell !== "on") {
        assertScope(scopes, "sandboxes");
    }
    const { slug } = await find(given);
    const run = await runIc(["sandbox", "logs", slug, "--tail", String(lines)], () => {});
    if (run.code !== 0) {
        throw new Error(`The log of "${slug}" could not be read on this device.\n\n${run.output}`);
    }
    return run.output;
};

export const sandboxLogs = async (slug: string, lines: number | undefined, scopes: DeviceScopes): Promise<string> => {
    const text = await readLogs(slug, lines ?? DEFAULT_LOG_LINES, scopes);
    return text === "" ? `Sandbox "${slug}" has logged nothing yet.` : text;
};

// The same reading, as a flow: the Devices view's Logs button, travelling the machine door every other button
// on that row travels. It changes nothing, and needs no separate route since the stream's shape is already
// "many lines, then an outcome".
export const tailSandboxLogs = async (slug: string, scopes: DeviceScopes, onLine: (line: string) => void): Promise<string> => {
    // Blank lines kept: they are the log's own spacing (runStreamed keeps them too).
    const output = await readLogs(slug, DEFAULT_LOG_LINES, scopes);
    const lines = output === "" ? [] : output.split(/\r?\n/);
    for (const line of lines) {
        onLine(line);
    }
    return lines.length === 0 ? `"${slug}" has logged nothing yet.` : `The last ${lines.length} lines from "${slug}".`;
};
