import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { ScopeError } from "../policy.js";
import { lineSplitter } from "./ic-run.js";
import {
    createSandbox,
    diagnoseSandbox,
    findIn,
    fleetFrom,
    forgetShape,
    icConnectArgs,
    icConnectEnv,
    icRunnerArgs,
    icSwapArgs,
    olderResizePlan,
    listSandboxes,
    manageSandbox,
    prepareInBackground,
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
import { checkPerIcFile, featuresFrom, fetchIc, icAssetName, icFeaturesFrom, icNeedsFetch, icVersionFrom } from "./ic-binary.js";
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
const quiet = (): void => undefined;

// What an ic newer than this agent may say in a way it cannot read yet costs that one field, not the whole listing: a
// Devices view that went blank over a new outcome word would hide every sandbox on the machine.
test("the fleet is ic's own listing: whole, past a note on the same stream, less any optional field this agent cannot read", () => {
    const egress = {
        policy: { profile: "internet-only", allow: [{ to: "192.168.1.20", ports: [445], protocol: "tcp" }] },
        revision: "r7",
        effectiveProfile: "internet-only",
        neverAllow: [],
        state: "enforced",
        match: "address",
        blocked: [{ to: "192.168.1.1", port: 80, protocol: "tcp", packets: 3 }],
    } satisfies DeviceSandbox["egress"];
    expect(fleetFrom(`note: something\r\n${JSON.stringify([{ ...listed, egress }])}\r\n`)).toEqual([{ ...listed, egress }]);
    expect(fleetFrom("[]")).toEqual([]);
    // The owner's name, which ic calls displayName: without it an agent asked for "translations" saw only slugs.
    expect(fleetFrom(JSON.stringify([{ ...listed, displayName: "translations" }]))).toEqual([{ ...listed, name: "translations" }]);
    expect(fleetFrom(JSON.stringify([{ ...listed, displayName: "  " }]))).toEqual([listed]);
    const unreadable = { ...listed, egress: { ...egress, state: "melting" }, lastUpdate: { result: "exploded", at: 1 }, rollbackTargets: "soon" };
    expect(fleetFrom(JSON.stringify([unreadable]))).toEqual([listed]);
});

// An ic from before `--json` prints a usage error or the text listing; either way it is not a fleet of nothing.
test("an ic that does not answer the listing is named, never read as a machine with no sandboxes", () => {
    expect(() => fleetFrom("[2026-10-01] running   work\n")).toThrow(/did not answer `ic sandbox list --json`/);
    expect(() => fleetFrom(JSON.stringify([{ slug: "work" }]))).toThrow(/update ic/);
});

// Agents copy whichever column list_sandboxes showed them, and were refused all but the slug (2026-11): the sandbox id,
// the container name and the owner's name each find the sandbox, whatever their case, and a name two share finds neither.
test("a sandbox is found by its id, its container name or the owner's name, and a shared name lists both", () => {
    const platform: DeviceSandbox = {
        slug: "sandbox-a4ba63bf2aa5",
        container: "intentic-sandbox-sandbox-a4ba63bf2aa5",
        running: true,
        image: "img:1",
        name: "Translations",
    };
    const other: DeviceSandbox = { slug: "work", container: "intentic-sandbox-work", running: false, image: "img:1", name: "Shop", parked: true };
    const boxes = [other, platform];
    for (const given of ["sandbox-a4ba63bf2aa5", "A4BA63BF2AA5", "intentic-sandbox-sandbox-a4ba63bf2aa5", " Translations "]) {
        expect(findIn(boxes, given)).toEqual(platform);
    }
    expect(findIn(boxes, "WORK")).toEqual(other);
    expect(() => findIn(boxes, "nope")).toThrow(/^No sandbox "nope" on this device\. It has: work .*sandbox-a4ba63bf2aa5/);
    expect(() => findIn([], "nope")).toThrow('No sandbox "nope" on this device. It runs none.');
    const twin: DeviceSandbox = { ...other, slug: "work2", container: "intentic-sandbox-work2", name: "translations" };
    expect(() => findIn([...boxes, twin], "translations")).toThrow(/^2 sandboxes on this device are named "translations"/);
});

// ---- the switches ----

// A full shell does not imply managing. Reading is a way of seeing, which either switch opens.
test("every verb that changes a sandbox is refused by the sandboxes switch alone, and every read only when both are off", async () => {
    const code = "code-abc";
    const platform = "https://api.intentic.dev";
    const off = grantWith("agent", { sandboxes: "off" });
    const blind = grantWith("agent", { shell: "off", sandboxes: "off" });
    // Started one at a time: one that is not refused would leave the rest rejecting under another test.
    const refused: readonly (() => Promise<unknown>)[] = [
        async () => await manageSandbox("stop", "work", off),
        async () => await createSandbox("reviewer", code, platform, off, quiet),
        async () => await reconnectSandbox("work", code, platform, off, quiet),
        async () => await shapeSandbox("work", { cpus: 4 }, "nextRestart", off, quiet),
        async () => await reshapeSandbox("work", { memoryGib: 12 }, off, quiet),
        async () => await forgetShape("work", off, quiet),
        async () => await swapSandbox("update", "work", undefined, off, quiet),
        async () => await prepareInBackground("work", off, quiet),
        async () => await removeSandbox("work", off, quiet),
        async () => await runnerFlow("runner-up", "rig", "https://x", "p", {}, off, quiet),
        async () => await runnerFlow("runner-remove", "rig", undefined, undefined, {}, off, quiet),
        async () => await listSandboxes(blind),
        async () => await sandboxLogs("work", 50, blind),
        async () => await tailSandboxLogs("work", blind, quiet),
        async () => await diagnoseSandbox("work", blind),
    ];
    for (const verb of refused) {
        const failure = await verb().catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(ScopeError);
        expect(String(failure)).toContain("Manage sandboxes on this device");
    }
});

// ---- the flows that run `ic` ----

// An argument that regresses to a different position binds to a different parameter and fails silently, much later, as
// something else.
test("each swap builds the argv ic actually takes, and refuses one that would be a different swap", () => {
    expect(icSwapArgs("update", "work", undefined)).toEqual(["sandbox", "update", "work"]);
    expect(icSwapArgs("rebuild", "work", "deadbeef")).toEqual(["sandbox", "rebuild", "work", "deadbeef"]);
    expect(icSwapArgs("apply", "work", "deadbeef")).toEqual(["sandbox", "apply", "work", "deadbeef"]);
    expect(icSwapArgs("rollback", "work", undefined, "1.4.1")).toEqual(["sandbox", "rollback", "work", "--to", "1.4.1"]);
    // `prepare` never restarts a sandbox, and a digest here would silently turn it into a rebuild.
    expect(icSwapArgs("prepare", "work", "deadbeef")).toEqual(["sandbox", "prepare", "work"]);
    // The hash is the trust anchor: only content that still hashes to what the owner reviewed is ever built.
    expect(() => icSwapArgs("rebuild", "work", undefined)).toThrow(/hash.*required/i);
    expect(() => icSwapArgs("apply", "work", "")).toThrow(/hash.*required/i);
    expect(() => icSwapArgs("update", "work", undefined, "1.4.1")).toThrow(/only a rollback takes, not update/);
});

// Only a reconnect, which the owner confirmed in the browser, lets ic replace the sandbox it finds under the claim's name.
// No slug beside the claim: it would pick a second sandbox. `--` keeps a code starting with a hyphen from being a flag.
test("a claim is redeemed as one argument, replacing a sandbox only on a reconnect", () => {
    expect(icConnectArgs("  -Tq9xk  ", "reconnect")).toEqual(["sandbox", "connect", "-y", "--replace", "--", "-Tq9xk"]);
    expect(icConnectArgs("code-abc", "create")).toEqual(["sandbox", "connect", "-y", "--", "code-abc"]);
});

// The claim is single-use: a create that is going to be refused has to be refused BEFORE ic runs. Without a code, connect
// opens a wizard this machine has no terminal for; left to its default, ic redeems at production, which answers a dev
// platform's code with "invalid or expired".
test("a create or reconnect with no claim, or that does not name the minting platform, is refused before the fleet is read", async () => {
    const granted = grantWith("agent");
    await expect(createSandbox("reviewer", "  ", "https://api.intentic.dev", granted, quiet)).rejects.toThrow(/setupCode.*required/i);
    await expect(createSandbox("reviewer", "code-abc", "  ", granted, quiet)).rejects.toThrow(/platformUrl.*required/i);
    await expect(reconnectSandbox("work", "code-abc", undefined, granted, quiet)).rejects.toThrow(/platformUrl.*required/i);
});

// The daemon's own spelling of a dev platform on this machine resolves nowhere outside a container.
test("ic redeems the claim at the platform that minted it, a dev one at this machine's localhost", () => {
    expect(icConnectEnv("https://api.intentic.dev/")).toEqual({ PLATFORM_URL: "https://api.intentic.dev" });
    expect(icConnectEnv("https://host.docker.internal:6480")).toEqual({ PLATFORM_URL: "https://localhost:6480" });
});

test("the old reshape op maps onto the shape verb, the forget, or the restart that applies what is saved", () => {
    expect(olderResizePlan({ memoryGib: 12, cpus: null }, false)).toEqual({ kind: "shape", fields: { memoryGib: 12, cpus: null }, when: "now" });
    expect(olderResizePlan({ gpu: true }, true)).toEqual({ kind: "shape", fields: { gpu: true }, when: "nextRestart" });
    expect(olderResizePlan({}, true)).toEqual({ kind: "forget" });
    expect(olderResizePlan(undefined, false)).toEqual({ kind: "apply-saved" });
});

test("a shape that sets nothing is refused before ic is asked, so it can never restart anything", async () => {
    await expect(shapeSandbox("work", { memoryGib: undefined }, "now", grantWith("agent"), quiet)).rejects.toThrow(/has to set something/);
});

// A pairing lost here is invisible in the worst way: the container boots, dials, is refused, and reads as a network problem.
// An overlay riding without its hash would ask this machine to build content nobody's approval pins.
test("a runner is started with its parent's address, its pairing and a pinned overlay, or not at all", () => {
    const up = ["runner", "up", "https://x", "--pair", "p", "--name", "rig"];
    expect(icRunnerArgs("runner-up", "rig", "https://x", "p")).toEqual(up);
    const hash = "a".repeat(64);
    expect(icRunnerArgs("runner-up", "rig", "https://x", "p", { definitionFile: "/d/s.toml", overlayFile: "/d/o", environmentHash: hash })).toEqual([
        ...up,
        "--definition-file",
        "/d/s.toml",
        "--overlay-file",
        "/d/o",
        "--environment-hash",
        hash,
    ]);
    expect(() => icRunnerArgs("runner-up", "rig", "", "p")).toThrow(/address/i);
    expect(() => icRunnerArgs("runner-up", "rig", "https://x", "")).toThrow(/pairing/i);
    expect(() => icRunnerArgs("runner-up", "rig", "https://x", "p", { overlayFile: "/d/o" })).toThrow(/hash/);
    expect(() => icRunnerArgs("runner-up", "rig", "https://x", "p", { environmentHash: hash })).toThrow(/overlay/);
});

// A retry after an answer that never arrived must not be refused: ic's own "already removed" is the removal done. And an
// update that found the current image restarted nothing.
test("an answer says what ic's output says happened, not what was asked for", () => {
    expect(removalResult("work", "intentic: work is already removed: ic sandbox restore work brings it back, 6 days left.")).toContain(
        "was already removed",
    );
    expect(removalResult("work", "Removing work")).toMatch(/^Removed sandbox "work"\./);
    expect(swapResult("update", "work", "intentic: no newer sandbox image is available yet — your sandbox is already on the latest")).toContain(
        "Nothing was restarted",
    );
    expect(swapResult("update", "work", "intentic: cutover complete")).toMatch(/^Updated sandbox "work"\./);
});

test("removal refuses a slug ic would read as a flag, before running anything", async () => {
    await expect(removeSandbox("--all", grantWith("agent"), quiet)).rejects.toThrow(/is not a sandbox slug/);
});

// A log is a stream of chunks whose boundaries fall anywhere: a line split across two chunks is one line, and a blank
// line is the log's own spacing, not noise to drop.
test("a streamed run's lines survive chunk boundaries and keep their blank lines", () => {
    const lines: string[] = [];
    const split = lineSplitter((line) => lines.push(line));
    for (const chunk of ["first half of a long ", "line\n\nafter a blank\r", "\nlast without a newline"]) {
        split.push(chunk);
    }
    expect(lines).toEqual(["first half of a long line", "", "after a blank"]);
    split.end();
    // Ended again, there is nothing left over to be a line.
    split.end();
    expect(lines).toEqual(["first half of a long line", "", "after a blank", "last without a newline"]);
});

// ---- which `ic` ----

// ic grows verbs in the same release the agent starts using them, so an agent keeps the ic it runs at least as new as
// itself. A working-tree agent has no release to fetch and leaves the developer's ic alone.
test("an ic older than the agent, or none, is fetched; a newer one and a dev agent are left alone", () => {
    expect(icVersionFrom("ic 1.4.2\n")).toBe("1.4.2");
    expect(icVersionFrom("error: unexpected argument")).toBeUndefined();
    expect(icNeedsFetch("1.4.1", "1.4.2")).toBe(true);
    expect(icNeedsFetch(undefined, "1.4.2")).toBe(true);
    expect(icNeedsFetch("1.10.0", "1.9.0")).toBe(false);
    expect(icNeedsFetch(undefined, "0.0.0")).toBe(false);
});

// The optional ops are advertised from what the device's ic says it has: a sandbox must not send an op that would run
// against a flag that is not there.
test("a current ic's features are the words this agent knows, and an ic from before the verb says none", () => {
    const golden = readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/ic-features.json"), "utf8");
    expect(icFeaturesFrom(`${JSON.stringify(JSON.parse(golden))}\n`)).toContain("reachable-ways-back");
    expect(icFeaturesFrom('note\n{"features":["sleep","teleport"]}\n')).toEqual(["sleep"]);
    expect(icFeaturesFrom("error: unrecognized subcommand 'features'\n")).toBeUndefined();
    expect(icFeaturesFrom('{"features":"sleep"}')).toBeUndefined();
});

test("an older ic's features are read off its help, each flag spelled whole", () => {
    expect(featuresFrom("      --set <FIELD=JSON>", "      --to <VERSION>", "      --auto", "      --idle <MINUTES>")).toEqual([
        "reshape-later",
        "set-shape",
        "rollback-to",
        "background-prepare",
        "sleep",
    ]);
    expect(featuresFrom("      --settings <S>", "      --token <TOKEN>\n      --to-image <IMAGE>", "      --automatic", undefined)).toEqual([]);
});

// The ic every sandbox verb runs is replaced only by the release's own: one that does not match the release's signed
// SHA256SUMS is deleted where it landed and the installed ic stays. A failed fetch used to vanish, and the device's
// features shrank with nothing saying why: it is logged, and the same sentence is reported beside them.
test("an ic that does not check out against its release is never put in place, and the reason is logged and reported", async () => {
    const target = join(mkdtempSync(join(tmpdir(), "ic-fetch-")), "ic");
    writeFileSync(target, "the installed ic");
    const asked: string[] = [];
    const warned: string[] = [];
    const note = await fetchIc(target, "1.300.0", "1.313.0", {
        download: async (_url, to) => void writeFileSync(to, "a substituted binary"),
        verify: async (version, name, path) => {
            asked.push(`${version} ${name} ${path}`);
            throw new Error("not the one v1.313.0 published");
        },
        warn: (line) => warned.push(line),
    });
    expect(asked).toEqual([`1.313.0 ${icAssetName()} ${target}.download`]);
    expect(note).toMatch(/1\.300\.0.*1\.313\.0.*not the one v1\.313\.0 published/);
    expect(warned).toEqual([note ?? ""]);
    expect(readFileSync(target, "utf8")).toBe("the installed ic");
    expect(existsSync(`${target}.download`)).toBe(false);
});

// Once per process let a setup script that put an older ic back leave a current agent driving it for days, every
// listing refused (2026-10-07). The check holds for the file it was about, and only for that file.
test("checks ic again when the file is replaced, and after a check that failed, but not for the file its own fetch left", async () => {
    let file = "installed";
    let fetches: string | undefined = "fetched";
    let checks = 0;
    const ensure = checkPerIcFile(
        async () => file,
        async () => {
            checks += 1;
            file = fetches ?? file;
            return fetches !== undefined;
        },
    );
    await ensure();
    await ensure();
    expect(checks).toBe(1);
    file = "put back by a setup script";
    await ensure();
    expect(checks).toBe(2);
    file = "put back again";
    fetches = undefined;
    await ensure();
    await ensure();
    expect(checks).toBe(4);
});
