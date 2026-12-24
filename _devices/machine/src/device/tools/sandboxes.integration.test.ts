import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { ScopeError } from "../policy.js";
import { lineSplitter } from "./ic-run.js";
import {
    createSandbox,
    findIn,
    fleetFrom,
    forgetShape,
    icConnectArgs,
    icConnectEnv,
    icRemoveArgs,
    icRunnerArgs,
    icBackgroundPrepareArgs,
    icSwapArgs,
    olderResizePlan,
    listSandboxes,
    manageSandbox,
    reconnectSandbox,
    removalResult,
    removeSandbox,
    reshapeSandbox,
    runnerFlow,
    sandboxLogs,
    shapeSandbox,
    swapSandbox,
    swapResult,
    tailSandboxLogs,
} from "./sandboxes.js";
import { checkPerIcFile, featuresFrom, fetchIc, icAssetName, icCandidates, icFeaturesFrom, icNeedsFetch, icVersionFrom } from "./ic-binary.js";
import { grantWith } from "../device-testing.js";

// What ic prints for `ic sandbox list --json`, verbatim from its listing (listing.blood's own test builds the same object):
// the agent parses it against the contract rather than re-deriving any of it from docker.
const listed = {
    slug: "work",
    container: "intentic-sandbox-work",
    running: true,
    image: "ghcr.io/intentic/sandbox:stable",
    tunnelRunning: false,
    resources: {
        memoryBytes: 12 * 1024 ** 3,
        cpus: 4,
        privileged: false,
        gpu: true,
        hostRuntime: ["--gpus=all"],
        overlayRuntime: ["--device=/dev/net/tun"],
        shape: { memoryGib: 12, cpus: null, privileged: false, gpu: true },
        desired: { memoryGib: 20, cpus: null, privileged: false, gpu: true },
    },
    staged: { image: "img:next", version: "1.4.2" },
};

test("the fleet is ic's own listing, read as the contract's rows with nothing added or merged", () => {
    expect(fleetFrom(`${JSON.stringify([listed])}\n`)).toEqual([listed]);
    // A note ic wrote to the same stream (a CRLF console, a warning) does not hide the listing.
    expect(fleetFrom(`note: something\r\n${JSON.stringify([listed])}\r\n`)).toEqual([listed]);
    expect(fleetFrom("[]")).toEqual([]);
});

// A newer ic says more about each sandbox (its version, a swap it left parked, its probation, what it can go back to),
// and all of it arrives as the contract's own fields.
test("a newer ic's row, parked mid-swap with its probation and rollback targets, is read whole", () => {
    const parked: DeviceSandbox = {
        slug: "work",
        container: "intentic-sandbox-work",
        running: false,
        image: "ghcr.io/intentic/sandbox:stable",
        version: "1.4.2",
        parked: true,
        probationUntil: 1_800_000_000_000,
        lastUpdate: { result: "restored", verb: "update", at: 1_799_999_000_000, from: "1.4.1", to: "1.4.2", reason: "it never became ready" },
        rollbackTargets: [{ image: "intentic-sandbox-rollback:work-1", version: "1.4.1" }],
    };
    expect(fleetFrom(JSON.stringify([parked]))).toEqual([parked]);
});

// (2026-10-27) What ic holds and enforces for a sandbox's egress reaches the daemon as ic said it; a status this agent
// cannot read costs that field alone.
test("a row's egress status passes through whole, and one this agent cannot read is dropped from the row", () => {
    const egress = {
        policy: { profile: "internet-only", allow: [{ to: "192.168.1.20", ports: [445], protocol: "tcp" }] },
        revision: "r7",
        effectiveProfile: "internet-only",
        neverAllow: [],
        state: "enforced",
        match: "address",
        blocked: [{ to: "192.168.1.1", port: 80, protocol: "tcp", packets: 3 }],
    } satisfies DeviceSandbox["egress"];
    expect(fleetFrom(JSON.stringify([{ ...listed, egress }]))).toEqual([{ ...listed, egress }]);
    expect(fleetFrom(JSON.stringify([{ ...listed, egress: { ...egress, state: "melting" } }]))).toEqual([listed]);
});

// What an ic newer than this agent may say in a way it cannot read yet costs that one field, not the whole listing: a
// Devices view that went blank over a new outcome word would hide every sandbox on the machine.
test("an optional field this agent cannot read is dropped from its row, and the row is kept", () => {
    const row = { ...listed, lastUpdate: { result: "exploded", at: 1 }, rollbackTargets: "soon" };
    expect(fleetFrom(JSON.stringify([row]))).toEqual([listed]);
});

// An ic from before `--json` prints a usage error or the text listing; either way it is not a fleet of nothing.
test("an ic that does not answer the listing is named, never read as a machine with no sandboxes", () => {
    expect(() => fleetFrom("running   work\n")).toThrow(/did not answer `ic sandbox list --json`/);
    expect(() => fleetFrom(JSON.stringify([{ slug: "work" }]))).toThrow(/update ic/);
});

// A sandbox an interrupted swap left parked is down, and start, rollback and update are exactly what bring it back: it is
// found by its own slug like any other, and a wrong slug's refusal says which ones are parked.
test("a parked sandbox is found by its slug, and a miss names what is parked", () => {
    const parked: DeviceSandbox = { slug: "work", container: "intentic-sandbox-work", running: false, image: "img:1", parked: true };
    expect(findIn([parked], "work")).toEqual(parked);
    expect(() => findIn([parked, listed], "other")).toThrow('No sandbox "other" on this device. It has: work (parked mid-swap), work.');
    expect(() => findIn([], "other")).toThrow('No sandbox "other" on this device. It runs none.');
});

// Agents copy whichever column list_sandboxes showed them, and were refused all but the slug (2026-11): the sandbox id,
// the container name and the owner's name each find the sandbox, whatever their case, and a name two share finds neither.
test("a sandbox is found by its id, its container name or the owner's name, and a shared name lists both", () => {
    const platform: DeviceSandbox = { slug: "sandbox-a4ba63bf2aa5", container: "intentic-sandbox-sandbox-a4ba63bf2aa5", running: true, image: "img:1", name: "Translations" };
    const other: DeviceSandbox = { slug: "work", container: "intentic-sandbox-work", running: true, image: "img:1", name: "Shop" };
    const boxes = [other, platform];
    for (const given of ["sandbox-a4ba63bf2aa5", "a4ba63bf2aa5", "A4BA63BF2AA5", "intentic-sandbox-sandbox-a4ba63bf2aa5", "translations", " Translations "]) {
        expect(findIn(boxes, given)).toEqual(platform);
    }
    expect(findIn(boxes, "WORK")).toEqual(other);
    expect(() => findIn(boxes, "nope")).toThrow('No sandbox "nope" on this device. It has: work ("Shop"), sandbox-a4ba63bf2aa5 ("Translations").');
    const twin: DeviceSandbox = { ...other, slug: "work2", container: "intentic-sandbox-work2", name: "translations" };
    expect(() => findIn([...boxes, twin], "translations")).toThrow(
        '2 sandboxes on this device are named "translations": sandbox-a4ba63bf2aa5 ("Translations"), work2 ("translations"). Name one by its slug.',
    );
});

test("listing is refused only when NEITHER grant covers it, naming the manage switch", async () => {
    await expect(listSandboxes(grantWith("agent", { shell: "off", sandboxes: "off" }))).rejects.toThrow(ScopeError);
    await expect(listSandboxes(grantWith("agent", { shell: "off", sandboxes: "off" }))).rejects.toThrow(/Manage sandboxes on this device/);
});

test("managing is refused by the sandboxes switch alone: a full shell does not imply it", async () => {
    await expect(manageSandbox("stop", "work", grantWith("agent", { sandboxes: "off" }))).rejects.toThrow(/Manage sandboxes on this device/);
});

// ---- the flows that run `ic` ----

// The argv, both platforms' worth of risk in one place: an argument that regresses to a different position
// binds to a different parameter and fails silently, much later, as something else.
test("each swap builds the argv ic actually takes", () => {
    expect(icSwapArgs("update", "work", undefined)).toEqual(["sandbox", "update", "work"]);
    expect(icSwapArgs("rollback", "work", undefined)).toEqual(["sandbox", "rollback", "work"]);
    expect(icSwapArgs("rebuild", "work", "deadbeef")).toEqual(["sandbox", "rebuild", "work", "deadbeef"]);
    // A live apply takes the same trust anchor in the same place, and refuses to go without it.
    expect(icSwapArgs("apply", "work", "deadbeef")).toEqual(["sandbox", "apply", "work", "deadbeef"]);
    expect(() => icSwapArgs("apply", "work", undefined)).toThrow(/"hash" is required to apply/);
    expect(() => icSwapArgs("apply", "work", undefined, "1.4.1")).toThrow(/only a rollback takes/);
    // `prepare` is the one that must never reach `update`: it exists precisely because it does not restart the
    // sandbox, and a verb that slipped would recreate a container someone was told nothing about.
    expect(icSwapArgs("prepare", "work", undefined)).toEqual(["sandbox", "prepare", "work"]);
    // A hash tagging along changes nothing: prepare re-applies whatever the owner has approved, and taking a
    // digest here would silently turn it into a rebuild.
    expect(icSwapArgs("prepare", "work", "deadbeef")).toEqual(["sandbox", "prepare", "work"]);
});

// A rollback may name which of the versions kept on the machine it goes back to; nothing else takes a `to`, and one that
// arrived on another swap is refused rather than dropped, since the swap without it is a different swap.
test("a rollback carries its `to` to ic, and no other swap takes one", () => {
    expect(icSwapArgs("rollback", "work", undefined, "1.4.1")).toEqual(["sandbox", "rollback", "work", "--to", "1.4.1"]);
    expect(icSwapArgs("rollback", "work", undefined, undefined)).toEqual(["sandbox", "rollback", "work"]);
    expect(() => icSwapArgs("update", "work", undefined, "1.4.1")).toThrow('"to" names a version to go back to, which only a rollback takes, not update.');
    expect(() => icSwapArgs("rebuild", "work", "deadbeef", "1.4.1")).toThrow(/only a rollback takes, not rebuild/);
});

// ic sandbox connect derives the sandbox from the claim; a slug alongside it would pick a second one.
test("a reconnect redeems the claim and lets ic derive the sandbox from it", () => {
    expect(icConnectArgs("code-abc", "reconnect")).toEqual(["sandbox", "connect", "-y", "--replace", "--", "code-abc"]);
    expect(icConnectArgs("  code-abc  ", "reconnect")).toEqual(["sandbox", "connect", "-y", "--replace", "--", "code-abc"]);
});

// ic refuses to reinstall a sandbox it already has unless told to: only a reconnect, which the owner confirmed in the
// browser, says so, and a create never does, so a claim for a name already taken is refused by ic too.
test("only a reconnect lets ic replace the sandbox it finds under the claim's name", () => {
    expect(icConnectArgs("code-abc", "reconnect")).toContain("--replace");
    expect(icConnectArgs("code-abc", "create")).toEqual(["sandbox", "connect", "-y", "--", "code-abc"]);
});

// A code starting with a hyphen is a code, not a flag: `--` is what keeps the argument parser from reading it as one.
test("a reconnect passes a hyphen-leading code as a value", () => {
    expect(icConnectArgs("-Tq9xk", "reconnect")).toEqual(["sandbox", "connect", "-y", "--replace", "--", "-Tq9xk"]);
});

test("a reconnect with no claim is refused rather than run as a bare connect", () => {
    // Without a code, ic sandbox connect -y opens an interactive wizard this machine has no terminal for.
    expect(() => icConnectArgs(undefined, "reconnect")).toThrow(/setupCode.*required/i);
    expect(() => icConnectArgs("", "reconnect")).toThrow(/required/i);
    expect(() => icConnectArgs("   ", "create")).toThrow(/required/i);
});

// The claim is single-use: a create that would land on a name already taken has to refuse BEFORE ic runs, or the
// owner pays a round trip to the platform for a code that bought nothing.
test("a create with no claim is refused before the fleet is even read", async () => {
    await expect(createSandbox("reviewer", undefined, "https://api.intentic.dev", grantWith("agent"), () => {})).rejects.toThrow(/setupCode.*required/i);
});

// Left to its default, ic redeems at production, which answers a dev platform's code with "invalid or expired".
test("a create or reconnect that does not name the minting platform is refused before the fleet is even read", async () => {
    await expect(createSandbox("reviewer", "code-abc", undefined, grantWith("agent"), () => {})).rejects.toThrow(/platformUrl.*required/i);
    await expect(reconnectSandbox("work", "code-abc", undefined, grantWith("agent"), () => {})).rejects.toThrow(/platformUrl.*required/i);
    await expect(createSandbox("reviewer", "code-abc", "  ", grantWith("agent"), () => {})).rejects.toThrow(/platformUrl.*required/i);
});

test("creating is refused by the sandboxes switch, like every other verb that runs ic", async () => {
    await expect(createSandbox("reviewer", "code-abc", "https://api.intentic.dev", grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(
        /Manage sandboxes on this device/,
    );
});

test("ic redeems the claim at the platform that minted it", () => {
    expect(icConnectEnv("https://api.intentic.dev")).toEqual({ PLATFORM_URL: "https://api.intentic.dev" });
    expect(icConnectEnv("https://api.intentic.dev/")).toEqual({ PLATFORM_URL: "https://api.intentic.dev" });
});

// The daemon's own spelling of a dev platform on this machine resolves nowhere outside a container.
test("a platform the daemon reaches as host.docker.internal is redeemed at this machine's localhost, port kept", () => {
    expect(icConnectEnv("https://host.docker.internal:6480")).toEqual({ PLATFORM_URL: "https://localhost:6480" });
});

test("a rebuild without the approved digest is refused rather than built against nothing", () => {
    // The hash is the trust anchor: only content that still hashes to what the owner reviewed is ever built, so a
    // missing one has to stop the flow rather than fall through to an unpinned rebuild.
    expect(() => icSwapArgs("rebuild", "work", undefined)).toThrow(/hash.*required/i);
    expect(() => icSwapArgs("rebuild", "work", "")).toThrow(/approved/);
});

// The old op is carried out by the same `ic sandbox shape` argv as `set-shape`: its delta is a shape, `later` is the next
// restart, an empty `later` forgets, and an empty ask now is the restart that applies what is saved.
test("the old reshape op maps onto the shape verb, the forget, or the restart that applies what is saved", () => {
    expect(olderResizePlan({ memoryGib: 12, cpus: null }, false)).toEqual({ kind: "shape", fields: { memoryGib: 12, cpus: null }, when: "now" });
    expect(olderResizePlan({ gpu: true }, true)).toEqual({ kind: "shape", fields: { gpu: true }, when: "nextRestart" });
    expect(olderResizePlan(undefined, true)).toEqual({ kind: "forget" });
    expect(olderResizePlan({}, true)).toEqual({ kind: "forget" });
    expect(olderResizePlan(undefined, false)).toEqual({ kind: "apply-saved" });
});

test("a shape that sets nothing is refused before ic is asked, so it can never restart anything", async () => {
    await expect(shapeSandbox("work", {}, "now", grantWith("agent"), () => {})).rejects.toThrow(/has to set something/);
    await expect(shapeSandbox("work", { memoryGib: undefined }, "nextRestart", grantWith("agent"), () => {})).rejects.toThrow(/has to set something/);
});

test("setting and forgetting a shape are refused by the sandboxes switch, like every verb that runs ic", async () => {
    await expect(shapeSandbox("work", { cpus: 4 }, "nextRestart", grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(
        /Manage sandboxes on this device/,
    );
    await expect(forgetShape("work", grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(/Manage sandboxes on this device/);
});

test("reshaping is refused by the sandboxes switch, like the swaps it shares a door with", async () => {
    await expect(reshapeSandbox("work", { memoryGib: 12 }, grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(
        /Manage sandboxes on this device/,
    );
});

test("removal confirms itself, because there is no terminal on this end to answer ic's prompt", () => {
    expect(icRemoveArgs("work")).toEqual(["sandbox", "remove", "work", "-y"]);
});

// The runner argv, which carries something no other flow does: a single-use pairing. An argument lost here is
// invisible in the worst way: the container boots, dials, is refused, and reads as a network problem.
test("a runner is started with its parent's address and its pairing, and removed without a prompt", () => {
    expect(icRunnerArgs("runner-up", "rig", "https://sandbox-x.intentic.dev", "pair-1")).toEqual([
        "runner",
        "up",
        "https://sandbox-x.intentic.dev",
        "--pair",
        "pair-1",
        "--name",
        "rig",
    ]);
    expect(icRunnerArgs("runner-remove", "rig", undefined, undefined)).toEqual(["runner", "remove", "rig", "-y"]);
});

test("a runner start with no way home is refused before anything is spawned", () => {
    // A container with no parent URL, or none of the pairing that gets it enrolled, is a container somebody has to
    // clean up by hand: it can never become a runner, and it says nothing about why.
    expect(() => icRunnerArgs("runner-up", "rig", "", "pair-1")).toThrow(/address/i);
    expect(() => icRunnerArgs("runner-up", "rig", "https://sandbox-x.intentic.dev", "")).toThrow(/pairing/i);
});

test("both runner ops ride the sandboxes switch", async () => {
    const off = grantWith("agent", { sandboxes: "off" });
    await expect(runnerFlow("runner-up", "rig", "https://x", "p", {}, off, () => undefined)).rejects.toBeInstanceOf(ScopeError);
    await expect(runnerFlow("runner-remove", "rig", undefined, undefined, {}, off, () => undefined)).rejects.toBeInstanceOf(ScopeError);
});

// The parent's shape files, appended only when they exist. The hash is the trust anchor: an overlay riding
// without one would ask this machine to build content nobody's approval pins.
test("shape files ride the runner-up argv, and an overlay without its hash is refused", () => {
    expect(icRunnerArgs("runner-up", "rig", "https://x", "p", { definitionFile: "/tmp/d/sandbox.toml" })).toEqual([
        "runner",
        "up",
        "https://x",
        "--pair",
        "p",
        "--name",
        "rig",
        "--definition-file",
        "/tmp/d/sandbox.toml",
    ]);
    expect(icRunnerArgs("runner-up", "rig", "https://x", "p", { overlayFile: "/tmp/d/overlay.Dockerfile", environmentHash: "a".repeat(64) })).toEqual(
        [
            "runner",
            "up",
            "https://x",
            "--pair",
            "p",
            "--name",
            "rig",
            "--overlay-file",
            "/tmp/d/overlay.Dockerfile",
            "--environment-hash",
            "a".repeat(64),
        ],
    );
    expect(() => icRunnerArgs("runner-up", "rig", "https://x", "p", { overlayFile: "/tmp/d/overlay.Dockerfile" })).toThrow(/hash/);
    expect(() => icRunnerArgs("runner-up", "rig", "https://x", "p", { environmentHash: "a".repeat(64) })).toThrow(/overlay/);
});

// The agent's own install is preferred over PATH, per platform: a developer's global copy answers on the
// machine where this was written and nothing answers on a real user's.
test("ic is looked for where the installers put it before PATH is tried", () => {
    expect(icCandidates("linux", "/home/ada")).toEqual(["/home/ada/.intentic/ic/bin/ic", "/usr/local/bin/ic", "ic"]);
    expect(icCandidates("win32", "C:\\Users\\Ada")).toEqual(["C:\\Users\\Ada\\.intentic\\ic\\bin\\ic.exe", "ic.exe"]);
});

// ic grows verbs in the same release the agent starts using them, so an agent keeps the ic it runs at least as new as
// itself. A working-tree agent has no release to fetch and leaves the developer's ic alone.
test("an ic older than the agent, or none, is fetched; a newer one and a dev agent are left alone", () => {
    expect(icVersionFrom("ic 1.4.2\n")).toBe("1.4.2");
    expect(icVersionFrom("error: unexpected argument")).toBeUndefined();
    expect(icNeedsFetch("1.4.1", "1.4.2")).toBe(true);
    expect(icNeedsFetch(undefined, "1.4.2")).toBe(true);
    expect(icNeedsFetch("1.4.2", "1.4.2")).toBe(false);
    expect(icNeedsFetch("1.10.0", "1.9.0")).toBe(false);
    expect(icNeedsFetch(undefined, "0.0.0")).toBe(false);
});

// The optional ops are advertised from what the device's ic says it has, not from a list written beside the agent: an
// agent whose ic cannot take the contract's shape must not be sent an op it would run against a flag that is not there.
test("advertises an optional op only when the ic under the agent takes the contract's shape", () => {
    const shape = "Usage: ic sandbox shape [OPTIONS] <SLUG>\n      --set <FIELD=JSON>\n      --when <WHEN>";
    expect(featuresFrom(shape)).toEqual(["reshape-later", "set-shape"]);
    // An ic from before `--set` has the verb but not the shape as the contract spells it.
    expect(featuresFrom("Usage: ic sandbox shape [OPTIONS] <SLUG>\n      --when <WHEN>")).toEqual([]);
    expect(featuresFrom(undefined)).toEqual([]);
});

// (2026-10-20) A current ic says what it implements itself, the features no flag shows among them; only an ic from before
// `ic features` is read off its help.
test("takes the features a current ic says it has, the words this agent knows, and reads an older ic's help instead", () => {
    const golden = readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/ic-features.json"), "utf8");
    expect(icFeaturesFrom(`${JSON.stringify(JSON.parse(golden))}\n`)).toContain("reachable-ways-back");
    expect(icFeaturesFrom('note\n{"features":["sleep","teleport"]}\n')).toEqual(["sleep"]);
    // (2026-10-27) `egress` is advertised only on ic's own word: no help flag stands for it.
    expect(icFeaturesFrom('{"features":["sleep","egress"]}')).toEqual(["sleep", "egress"]);
    // An ic that can put an approved environment into a running sandbox says so; this agent carries it as `apply`.
    expect(icFeaturesFrom('{"features":["live-apply"]}')).toEqual(["live-apply"]);
    expect(featuresFrom("Usage: ic sandbox shape [OPTIONS] <SLUG>\n      --set <SHAPE>", "--to", "--auto", "--idle")).not.toContain("egress");
    // An ic from before the verb answers with clap's usage error, which is no list.
    expect(icFeaturesFrom("error: unrecognized subcommand 'features'\n")).toBeUndefined();
    expect(icFeaturesFrom('{"features":"sleep"}')).toBeUndefined();
    expect(icFeaturesFrom(undefined)).toBeUndefined();
});

// `rollback-to` is advertised only when the ic under the agent can go back to a chosen version: the daemon sends a
// rollback's `to` to no other agent, since an older one refuses the field.
test("advertises rollback-to only when ic's rollback takes --to, spelled whole", () => {
    const rollback = "Usage: ic sandbox rollback [OPTIONS] [SLUG]\n      --to <VERSION>\n      --skip-preflight";
    expect(featuresFrom(undefined, rollback)).toEqual(["rollback-to"]);
    expect(featuresFrom("      --set <FIELD=JSON>", rollback)).toEqual(["reshape-later", "set-shape", "rollback-to"]);
    // An ic from before `--to`, and flags that merely begin with the same letters.
    expect(featuresFrom(undefined, "Usage: ic sandbox rollback [OPTIONS] [SLUG]\n      --skip-preflight")).toEqual([]);
    expect(featuresFrom(undefined, "      --token <TOKEN>\n      --to-image <IMAGE>")).toEqual([]);
});

// `background-prepare` is what the update card checks before it sends `prepare-background` when it opens: an agent
// advertises it only when its ic can prepare unattended, the only way this agent runs that op.
test("advertises background-prepare only when ic's prepare takes --auto, spelled whole", () => {
    const prepare = "Usage: ic sandbox prepare [OPTIONS] [SLUG]\n      --channel <CHANNEL>\n      --auto";
    expect(featuresFrom(undefined, undefined, prepare)).toEqual(["background-prepare"]);
    expect(featuresFrom(undefined, undefined, "Usage: ic sandbox prepare [OPTIONS] [SLUG]\n      --channel <CHANNEL>")).toEqual([]);
    expect(featuresFrom(undefined, undefined, "      --automatic")).toEqual([]);
});

// `sleep` is what a Devices row checks before it offers Sleep: an agent advertises it only when its ic has the verb.
test("advertises sleep only when ic has `sandbox sleep`, read off its --idle spelled whole", () => {
    const sleep = "Usage: ic sandbox sleep [OPTIONS] [SLUG]\n      --idle <MINUTES>\n      --json";
    expect(featuresFrom(undefined, undefined, undefined, sleep)).toEqual(["sleep"]);
    expect(featuresFrom(undefined, undefined, undefined, undefined)).toEqual([]);
    expect(featuresFrom(undefined, undefined, undefined, "      --idleness <N>")).toEqual([]);
});

test("a background download runs ic's unattended prepare, the same argv as the machine's own timer", () => {
    expect(icBackgroundPrepareArgs("work")).toEqual(["sandbox", "prepare", "work", "--auto"]);
});

// A log is a stream of chunks whose boundaries fall anywhere: a line split across two chunks is one line, and a blank
// line is the log's own spacing, not noise to drop.
test("a streamed run's lines survive chunk boundaries and keep their blank lines", () => {
    const lines: string[] = [];
    const split = lineSplitter((line) => lines.push(line));
    split.push("first half of a long ");
    split.push("line\n\nafter a blank\r");
    split.push("\nlast without a newline");
    expect(lines).toEqual(["first half of a long line", "", "after a blank"]);
    split.end();
    expect(lines).toEqual(["first half of a long line", "", "after a blank", "last without a newline"]);
    // A final newline ends the last line; it does not start an empty one.
    const ended: string[] = [];
    const tidy = lineSplitter((line) => ended.push(line));
    tidy.push("one\n");
    tidy.end();
    expect(ended).toEqual(["one"]);
});

// A failed fetch used to vanish: the old ic kept answering, the device's features shrank, and nothing said why. It is
// logged with its reason, and the same sentence is what the device reports beside its features.
test("a failed fetch of the current ic is logged with its reason and names the stale ic", async () => {
    const warned: string[] = [];
    const note = await fetchIc("/nonexistent-intentic-test/ic", "1.300.0", "1.313.0", {
        download: async () => {
            throw new Error("HTTP 404 for ic-linux-x64");
        },
        verify: async () => {},
        warn: (line) => warned.push(line),
    });
    expect(note).toContain("ic is out of date");
    expect(note).toContain("1.300.0");
    expect(note).toContain("1.313.0");
    expect(note).toContain("HTTP 404 for ic-linux-x64");
    expect(warned).toEqual([note!]);
    // No ic at all is said as such rather than as a version.
    expect(
        await fetchIc("/nonexistent-intentic-test/ic", undefined, "1.313.0", {
            download: async () => await Promise.reject(new Error("offline")),
            verify: async () => {},
            warn: () => {},
        }),
    ).toContain("none is installed");
});

// The ic every sandbox verb runs is replaced only by the release's own: one that does not match the release's signed
// SHA256SUMS is deleted where it landed, the installed ic stays, and the reason is the stale note's.
test("an ic that does not check out against its release is never put in place", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ic-fetch-"));
    const target = join(dir, "ic");
    writeFileSync(target, "the installed ic");
    const asked: string[] = [];
    const note = await fetchIc(target, "1.300.0", "1.313.0", {
        download: async (_url, to) => void writeFileSync(to, "a substituted binary"),
        verify: async (version, name, path) => {
            asked.push(`${version} ${name} ${path}`);
            throw new Error(`the downloaded ${name} is not the one v${version} published`);
        },
        warn: () => {},
    });
    expect(asked).toEqual([`1.313.0 ${icAssetName()} ${target}.download`]);
    expect(note).toContain(`the downloaded ${icAssetName()} is not the one v1.313.0 published`);
    expect(readFileSync(target, "utf8")).toBe("the installed ic");
    expect(existsSync(`${target}.download`)).toBe(false);
});

// Once per process let a setup script that put an older ic back leave a current agent driving it for days, every
// listing refused (2026-10-07). The check holds for the file it was about, and only for that file.
test("checks ic again when the file is replaced, and after a check that failed, but not otherwise", async () => {
    let file = "ic:5368832:1";
    const checks: string[] = [];
    let outcome = true;
    const ensure = checkPerIcFile(
        async () => file,
        async () => {
            checks.push(file);
            return outcome;
        },
    );
    await ensure();
    await ensure();
    expect(checks).toEqual(["ic:5368832:1"]);
    // A rehearsal's setup script downloads a three-week-old build over it.
    file = "ic:3988480:2";
    await ensure();
    expect(checks).toEqual(["ic:5368832:1", "ic:3988480:2"]);
    // A fetch that failed is tried again on the next press.
    file = "ic:3988480:3";
    outcome = false;
    await ensure();
    await ensure();
    expect(checks).toHaveLength(4);
});

// A fetch rewrites the file it checked: that is the file the check now holds for, not a replacement to check again.
test("holds a check that fetched for the file the fetch left behind", async () => {
    let file = "old";
    let checks = 0;
    const ensure = checkPerIcFile(
        async () => file,
        async () => {
            checks += 1;
            file = "fetched";
            return true;
        },
    );
    await ensure();
    await ensure();
    expect(checks).toBe(1);
});

test("a machine with no home still tries the rest", () => {
    expect(icCandidates("linux", undefined)).toEqual(["/usr/local/bin/ic", "ic"]);
    expect(icCandidates("win32", undefined)).toEqual(["ic.exe"]);
});

test("swapping is refused by the sandboxes switch, like managing", async () => {
    await expect(swapSandbox("update", "work", undefined, grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(/Manage sandboxes on this device/);
});

test("a live apply says nothing restarted, and what the processes already running keep", () => {
    expect(swapResult("apply", "work", "intentic: Applied the approved environment to work without a restart")).toMatch(
        /^Applied the approved environment to sandbox "work" without a restart\. .*terminals already open keep/,
    );
});

test("an update that found the current image reports no restart", () => {
    expect(swapResult("update", "work", "intentic: no newer sandbox image is available yet — your sandbox is already on the latest :stable it can pull.")).toBe(
        'Sandbox "work" is already up to date. Nothing was restarted.',
    );
    expect(swapResult("update", "work", "intentic: cutover complete")).toBe('Updated sandbox "work". Its files and its history were kept.');
});

// One switch for the whole lifecycle: a fleet the owner may manage is one the owner may clean up, and the refusal
// they get for trying names the switch the card actually has.
test("removal is refused by the sandboxes switch, like every other verb", async () => {
    await expect(removeSandbox("work", grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(ScopeError);
    await expect(removeSandbox("work", grantWith("agent", { sandboxes: "off" }), () => {})).rejects.toThrow(/Manage sandboxes on this device/);
});

// A retry after an answer that never arrived must not be refused: ic's own "already removed" is the removal done.
test("a removal of a sandbox already in the trash answers as done, not as refused", () => {
    expect(removalResult("work", "intentic: work is already removed: ic sandbox restore work brings it back, 6 days left.")).toMatch(
        /^Sandbox "work" was already removed from this device\./,
    );
    expect(removalResult("work", "Removing work")).toMatch(/^Removed sandbox "work"\./);
});

test("removal refuses a slug ic would read as a flag, before running anything", async () => {
    await expect(removeSandbox("--all", grantWith("agent"), () => {})).rejects.toThrow(/is not a sandbox slug/);
});

test("reading a log is covered by either grant, like listing", async () => {
    await expect(sandboxLogs("work", 50, grantWith("agent", { shell: "off", sandboxes: "off" }))).rejects.toThrow(/Manage sandboxes on this device/);
});

// The Devices view's Logs button reaches the same reading through the flow door, gated the same way: this one
// is a READ travelling a route whose other seven ops write.
test("the log flow is gated exactly like the log tool it shares a reading with", async () => {
    await expect(tailSandboxLogs("work", grantWith("agent", { shell: "off", sandboxes: "off" }), () => {})).rejects.toThrow(/Manage sandboxes on this device/);
});
