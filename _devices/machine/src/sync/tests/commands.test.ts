import { WORKSPACE_ROOT } from "@intentic/constants";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import {
    type DevicePairing,
    type DeviceReport,
    AGENT_STALL_AFTER_MS,
    type HostEnrollmentAnswer,
    HostEnrollmentAnswerSchema,
    SshHostKeySchema,
    type SyncEnrollmentAnswer,
    SyncEnrollmentAnswerSchema,
} from "@intentic/sandbox-contract/schemas/devices";
import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { stubGlobal } from "@intentic/testing/bun";
import type { Item } from "@intentic/local-agent";
import { agentItem, agentNote, buildSkewItem, CONFLICTS_SETTLED, conflictItems, linkItem, pairingItem, statusSummary } from "../../status.js";

// A status row as one string, glyph word first, the way a log carries it.
const said = (item: Item | undefined): string | undefined =>
    item === undefined ? undefined : `${item.tone} ${item.name}  ${item.meta ?? ""}`.trimEnd();
const pairingLine = (pairing: DevicePairing): string => said(pairingItem(pairing))!;
const linkLine = (link: Parameters<typeof linkItem>[0]): string => said(linkItem(link))!;
import { deliveryOf, placementChange, placementOf, projectAskedWithoutFlag, selectPairings, transportFor } from "../commands.js";
import { enrollKey } from "../setup/enroll-key.js";
import { sandboxesLeft, syncsAFolder } from "../uninstall.js";
import type { Pairing, SyncState } from "../config.js";

const jsonResponse = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// What a daemon answers an enrollment with, held to the shared contract so the fake cannot drift from the real route.
const enrolledAnswer = (answer: HostEnrollmentAnswer): Response => jsonResponse(200, HostEnrollmentAnswerSchema.parse(answer));
const olderAnswer = (answer: SyncEnrollmentAnswer): Response => jsonResponse(200, SyncEnrollmentAnswerSchema.parse(answer));

afterEach(() => {
    jest.restoreAllMocks();
});

const SANDBOX = "https://sandbox-abc.example.dev";
// Each answer in turn, and the paths asked.
const daemon = (...answers: readonly (Response | Error)[]): { readonly asked: string[] } => {
    const asked: string[] = [];
    stubGlobal("fetch", async (input: string | URL | Request) => {
        const answer = answers[asked.length] ?? answers.at(-1);
        asked.push(new URL(String(input)).pathname);
        if (answer === undefined || answer instanceof Error) {
            throw answer ?? new Error("no answer");
        }
        return answer.clone();
    });
    return { asked };
};
const enroll = (options: Parameters<typeof enrollKey>[3] = {}) => enrollKey(SANDBOX, "pair-token", "ssh-ed25519 AAAA", { delayMs: 0, ...options });

describe("enrollKey", () => {
    it("retries through transient tunnel-warmup failures, then returns the token + granted mode", async () => {
        const { asked } = daemon(
            new Error("getaddrinfo ENOTFOUND"),
            new Response("bad gateway", { status: 502 }),
            enrolledAnswer({ id: "files:rog", token: "ist_tok", mode: "mirror" }),
        );
        const connected = jest.fn(async () => undefined);
        expect(await enroll({ connected })).toEqual({ syncToken: "ist_tok", mode: "mirror", hostKey: undefined });
        expect(asked).toEqual(Array(3).fill("/system/hosts/enroll"));
        // The files alone: this device is connected to nothing.
        expect(connected).not.toHaveBeenCalled();
    });

    // Setup's pairing is good for both, and is spent by this one redemption: the connection is kept as soon as it is known.
    it("keeps the device connection a setup's pairing made beside its files", async () => {
        const { asked } = daemon(enrolledAnswer({ id: "rog", card: "rog", token: "iht_tok", mode: "sync" }));
        const connected = jest.fn(async () => undefined);
        expect(await enroll({ connected })).toMatchObject({ syncToken: "iht_tok", mode: "sync" });
        expect(connected).toHaveBeenCalledWith({ id: "rog", token: "iht_tok" });
        expect(asked).toHaveLength(1);
    });

    // A sandbox that hands its sshd's key over at enrollment is pinned by it (ssh.ts, replaceKnownHost); anything that is
    // not a public key line is dropped rather than written into known_hosts.
    it("carries the host key a sandbox hands over, and only a real key line", async () => {
        const key = SshHostKeySchema.parse("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostHostHostHostHostHostHostHostHostHost");
        const files = { id: "files:rog", token: "ist_tok", mode: "sync" } as const;
        daemon(enrolledAnswer({ ...files, hostKey: key }));
        expect(await enroll()).toEqual({ syncToken: "ist_tok", mode: "sync", hostKey: key });
        daemon(enrolledAnswer({ ...files, hostKey: `${key}\nevil ${key}` }));
        expect(await enroll()).toEqual({ syncToken: "ist_tok", mode: "sync", hostKey: undefined });
    });

    // An answer outside the contract (a mode this agent has no word for) is refused, not read as a grant it never made.
    // Our sentence and the field it names are pinned; how zod words the rest is zod's.
    it("refuses an answer the shared contract does not describe", async () => {
        daemon(jsonResponse(200, { id: "files:rog", token: "ist_tok", mode: "watch" }));
        await expect(enroll()).rejects.toThrow(/the sandbox enrolled this device but its answer could not be read: [\s\S]*\bmode\b/);
    });

    it("throws the same 502 message when warmup never resolves", async () => {
        const { asked } = daemon(new Response("bad gateway", { status: 502 }));
        await expect(enroll({ attempts: 3 })).rejects.toThrow(/enrolling the sync key failed \(502\)/);
        expect(asked).toHaveLength(3);
    });

    it("names who holds the sync, and asks no second door over it", async () => {
        const { asked } = daemon(jsonResponse(423, { error: "sync already active", machine: "omen" }));
        await expect(enroll()).rejects.toThrow(/already active on this sandbox from "omen"[\s\S]*--takeover/);
        expect(asked).toHaveLength(1);
    });

    // A daemon before 1.468.0, whose device door knows nothing of a sync key.
    describe("on an older sandbox", () => {
        const BOTH = ["/system/hosts/enroll", "/system/authorized-key"];
        const expired = new Response("nope", { status: 401 });

        it("asks the door it has for the key, once the first calls the pairing expired", async () => {
            const { asked } = daemon(expired, olderAnswer({ ok: true, syncToken: "ist_tok", mode: "mirror" }));
            const connected = jest.fn(async () => undefined);
            expect(await enroll({ connected })).toEqual({ syncToken: "ist_tok", mode: "mirror", hostKey: undefined });
            expect(asked).toEqual(BOTH);
            expect(connected).not.toHaveBeenCalled();
        });

        // Setup's token is armed at each of its doors on its own, so the first redeemed it for the connection alone.
        it("keeps the connection its device door made of setup's pairing, and gets the files at the other", async () => {
            const { asked } = daemon(enrolledAnswer({ id: "rog", card: "rog", token: "iht_tok" }), olderAnswer({ syncToken: "ist_tok" }));
            const connected = jest.fn(async () => undefined);
            // No mode said is file sync, as it was before there was a choice.
            expect(await enroll({ connected })).toEqual({ syncToken: "ist_tok", mode: "sync", hostKey: undefined });
            expect(connected).toHaveBeenCalledWith({ id: "rog", token: "iht_tok" });
            expect(asked).toEqual(BOTH);
        });

        it("says the pairing has expired when neither knows it, without retrying", async () => {
            const { asked } = daemon(expired);
            await expect(enroll()).rejects.toThrow(/pairing has expired/);
            expect(asked).toEqual(BOTH);
        });

        // The sync token IS the enrollment: it authorizes the port read, the machine report and the SSH transport. A daemon
        // that enrolls the key and hands back nothing to use it with fails here rather than as a Mutagen session that
        // silently never comes up.
        it("refuses an enrollment that comes back without a credential", async () => {
            daemon(expired, olderAnswer({ ok: true, mode: "sync" }));
            await expect(enroll()).rejects.toThrow(/no sync credential/);
        });
    });
});

// Which sandbox a command acts on. With a fleet on one machine, a real id is `sandbox-<hex>-<zone>`-shaped, so
// a human names it by the fragment they recognize; an ambiguous or unknown fragment must refuse rather than guess.
describe("selectPairings", () => {
    const pairing = (sandboxId: string): Pairing => ({
        sandboxUrl: `https://${sandboxId}/`,
        sandboxId,
        mode: "sync",
    });
    const first = pairing("sandbox-0738cd6b5027-intentic-dev");
    const second = pairing("sandbox-bce57bb9fe3b-intentic-dev");
    const state: SyncState = { pairings: [first, second] };

    it("selects every pairing when no sandbox is named", () => {
        expect(selectPairings(state, undefined)).toEqual(state.pairings);
    });

    it("selects by full sandbox id", () => {
        expect(selectPairings(state, "sandbox-bce57bb9fe3b-intentic-dev")).toEqual([second]);
    });

    it("selects by the fragment a human would type", () => {
        expect(selectPairings(state, "0738")).toEqual([first]);
    });

    // --sandbox is spelled one way on every command, and the setup commands take an address there.
    it("selects by the sandbox's address, as setup named it", () => {
        expect(selectPairings(state, "https://sandbox-0738cd6b5027-intentic-dev/")).toEqual([first]);
    });

    it("refuses an ambiguous fragment instead of picking one", () => {
        expect(() => selectPairings(state, "intentic-dev")).toThrow(/matches more than one/);
    });

    it("refuses an unknown fragment, listing what this machine does pair", () => {
        expect(() => selectPairings(state, "nope")).toThrow(/No paired sandbox matches nope\..*0738cd6b5027/s);
    });
});

// The two flags that place a folder, refused before enrollment spends the pairing token when they disagree.
// The skew that would sync a sandbox's whole /work into someone's own folder: ic asked for a project in the environment,
// and an install script older than this agent enrolled it without the flag.
describe("projectAskedWithoutFlag", () => {
    it("refuses a project the environment asked for and the flags do not carry", () => {
        expect(projectAskedWithoutFlag({ project: false }, { SYNC_PROJECT: "1" })).toContain("did not pass --project");
        expect(projectAskedWithoutFlag({ project: false }, { SYNC_REMOTE_DIR: "/work/my-app" })).toContain("did not pass --project");
    });

    it("lets through a project the flags carry, and an ordinary setup", () => {
        expect(projectAskedWithoutFlag({ project: true }, { SYNC_PROJECT: "1", SYNC_REMOTE_DIR: "/work/my-app" })).toBeUndefined();
        expect(projectAskedWithoutFlag({ project: false }, {})).toBeUndefined();
        expect(projectAskedWithoutFlag({ project: false }, { SYNC_REMOTE_DIR: "/work" })).toBeUndefined();
    });
});

describe("placementOf", () => {
    it("stores nothing for /work, whether it was spelled out or left to the default", () => {
        expect(placementOf({ project: false })).toEqual({});
        expect(placementOf({ remoteDir: "/work", project: false })).toEqual({});
    });

    it("places a project in its own folder under /work", () => {
        expect(placementOf({ remoteDir: "/work/my-app", project: true })).toEqual({ remoteDir: "/work/my-app", project: true });
    });

    it("refuses a project with no folder of its own, which would sync the whole workspace into it", () => {
        expect(() => placementOf({ project: true })).toThrow("--project needs --remote-dir /work/<name>");
        expect(() => placementOf({ remoteDir: "/work", project: true })).toThrow("--project needs --remote-dir /work/<name>");
    });

    it("refuses a project folder without --project, which would bring the state backup and git bridge into it", () => {
        expect(() => placementOf({ remoteDir: "/work/my-app", project: false })).toThrow(
            "--remote-dir /work/my-app is a project folder, so pass --project",
        );
    });
});

// How a new pairing reaches its sandbox: through Docker only for a project folder whose sandbox runs on this machine's
// own engine, ssh for everything else, and an explicit ask that cannot be met refused before the token is spent.
describe("transportFor", () => {
    const url = "https://sandbox-0123456789ab.sbx.example.dev";
    const here = async (): Promise<string | undefined> => "intentic-sandbox-sandbox-0123456789ab";
    const elsewhere = async (): Promise<string | undefined> => undefined;
    const project = { project: true as const };

    it("reaches a project on this machine's engine through Docker, naming its container", async () => {
        expect(await transportFor("auto", project, url, here)).toEqual({ transport: "docker", container: "intentic-sandbox-sandbox-0123456789ab" });
        expect(await transportFor("docker", project, url, here)).toEqual({ transport: "docker", container: "intentic-sandbox-sandbox-0123456789ab" });
    });

    // Stored as nothing, the shape every pairing made before Docker pairings has.
    it("keeps ssh for a sandbox elsewhere, for a workspace pairing, and whenever ssh is asked for", async () => {
        expect(await transportFor("auto", project, url, elsewhere)).toEqual({});
        expect(await transportFor("auto", {}, url, here)).toEqual({});
        expect(await transportFor("ssh", project, url, here)).toEqual({});
    });

    it("refuses Docker asked for where it cannot work", async () => {
        await expect(transportFor("docker", project, url, elsewhere)).rejects.toThrow(
            `--transport docker needs this sandbox's container running on this machine's Docker engine, and none here serves ${url}.`,
        );
        await expect(transportFor("docker", {}, url, here)).rejects.toThrow("--transport docker is for a project folder (--project)");
    });
});

// Setting a sandbox up again replaces its pairing, so where its folder syncs is refused as a change rather than taken:
// a project folder handed /work would get the whole workspace and the sandbox's state written into it.
describe("placementChange", () => {
    const workspace: Pairing = { sandboxUrl: "https://x.example.dev/", sandboxId: "x", mode: "sync", localDir: "/home/ada/intentic/x" };
    const project: Pairing = { ...workspace, localDir: "/home/ada/code/my-app", remoteDir: `${WORKSPACE_ROOT}/my-app`, project: true };

    it("lets a pairing be set up again where it already syncs, and a new sandbox anywhere", () => {
        expect(placementChange(workspace, {})).toBeUndefined();
        expect(placementChange(project, { remoteDir: "/work/my-app", project: true })).toBeUndefined();
        expect(placementChange(undefined, { remoteDir: "/work/my-app", project: true })).toBeUndefined();
        const portsOnly: Pairing = { sandboxUrl: workspace.sandboxUrl, sandboxId: workspace.sandboxId, mode: "mirror" };
        expect(placementChange(portsOnly, { remoteDir: "/work/my-app", project: true })).toBeUndefined();
    });

    it("refuses to turn a project folder into a copy of the whole workspace", () => {
        expect(placementChange(project, {})).toBe(
            "x was not set up again.\n   problem: it already syncs /home/ada/code/my-app with its /work/my-app as a project; setting it up again for /work would rewrite what that folder holds. Unpair it first, then set it up again.\n   fix:     intentic-machine sync uninstall --sandbox x",
        );
    });

    it("refuses to move a pairing to another sandbox folder or kind", () => {
        expect(placementChange(workspace, { remoteDir: "/work/my-app", project: true })).toContain(
            "already syncs /home/ada/intentic/x with its /work;",
        );
        expect(placementChange(project, { remoteDir: "/work/other", project: true })).toContain("setting it up again for /work/other as a project");
    });
});

// The status lines, pinned as sentences: this is the one output a user reads to find out whether their machine
// is doing what they think, and each assertion below is a way it has actually lied.
describe("pairingLine", () => {
    const synced = (overrides: Partial<DevicePairing> = {}): DevicePairing => ({
        sandboxId: "sandbox-0738cd6b5027-intentic-dev",
        mode: "sync",
        localDir: "/home/me/intentic/work",
        mutagenStatus: "watching",
        // A healthy pairing runs BOTH sessions, so the default fixture has both: otherwise every assertion below would
        // read a line already shouting about a missing backup.
        backupStatus: "watching",
        ...overrides,
    });

    // Mutagen omits an empty conflict list, so `conflicts` is absent on every healthy session; every well-behaved
    // sync used to interpolate it as "undefined conflict(s)".
    it("says nothing about conflicts when Mutagen reported none", () => {
        const pairing = synced();
        const line = pairingLine(pairing);
        expect(line).toContain(pairing.sandboxId);
        expect(line).toContain(pairing.localDir!);
        expect(line).toContain(pairing.mutagenStatus!);
        expect(line).toContain(pairing.backupStatus!);
        expect(pairingLine(synced({ conflicts: 0 }))).not.toContain("conflict");
    });

    it("prints the count when there IS one, because nothing else in the product ever says so", () => {
        const conflicts = 3;
        expect(pairingLine(synced({ conflicts }))).toContain(String(conflicts));
        expect(pairingLine(synced({ conflicts }))).toContain("conflict");
    });

    // The backup has its own word and its own shout: the workspace session going quiet is noticed within minutes,
    // the state backup going quiet costs nothing until the sandbox is gone and nothing was ever copied here.
    it("shouts when the state backup is not running, even though the folder syncs fine", () => {
        const line = pairingLine(synced({ backupStatus: undefined }));
        expect(line).toContain("watching");
        expect(line).toContain("backup");
        expect(line).not.toContain("backup watching");
        expect(pairingItem(synced({ backupStatus: undefined })).tone).toBe("fail");
    });

    // A project folder is the owner's own and carries no state backup by design, so its absence is not a gap to shout
    // about, and the line says which sandbox folder the local one holds.
    it("names a project pairing's sandbox folder and does not miss a backup it never has", () => {
        const line = pairingLine(synced({ localDir: "/home/me/code/my-app", remoteDir: `${WORKSPACE_ROOT}/my-app`, backupStatus: undefined }));
        expect(line).toBe("ok sandbox-0738cd6b5027-intentic-dev  /home/me/code/my-app ↔ /work/my-app · watching");
    });

    it("names the backup's own status when it has one of its own", () => {
        expect(pairingLine(synced({ backupStatus: "halted-on-root-emptied" }))).toContain("backup halted-on-root-emptied");
    });

    // The failure this line exists for: a pairing whose session was never created has no status, and an empty
    // bracket put "not syncing at all" one space from "fine".
    it("shouts when a sync pairing has no session at all", () => {
        const withoutSession = pairingLine(synced({ mutagenStatus: undefined }));
        const withSession = pairingLine(synced());
        expect(withoutSession).not.toBe(withSession);
        expect(withoutSession).toContain("no file-sync session");
        expect(pairingItem(synced({ mutagenStatus: undefined })).tone).toBe("fail");
    });

    // The pause the owner can end by freeing room says so, with the numbers; a held repo's history is a warning, since its
    // files still sync.
    it("says why a pairing is paused when its drive is short of room, and which repos' history lags", () => {
        const lowDisk = { since: 1, freeBytes: 3.2 * 1024 ** 3, totalBytes: 953 * 1024 ** 3 };
        const low = pairingLine(synced({ paused: true, lowDisk }));
        expect(low).toContain("its drive has 3.2 GB free of 953 GB; resumes by itself once there is room");
        expect(pairingItem(synced({ paused: true, lowDisk })).tone).toBe("fail");
        const held = synced({ bridgeHolds: [{ repo: "firma-backup", reason: "stalled", failures: 2, since: 1, retryAt: Date.now() + 30 * 60_000 }] });
        expect(pairingLine(held)).toContain("git history of firma-backup not following the sandbox (the last fetch stopped moving); next try in 30 min");
        expect(pairingItem(held).tone).toBe("warn");
    });

    it("says paused when it is paused, over whatever Mutagen last reported", () => {
        expect(pairingLine(synced({ paused: true }))).toContain("· paused");
        expect(pairingItem(synced({ paused: true })).tone).toBe("warn");
    });

    // A mirror-only enrollment has no file sync to have an opinion about, so the absent status is a fact about the
    // mode, not a missing session.
    it("leaves a ports-only enrollment alone", () => {
        expect(pairingLine({ sandboxId: "friend", mode: "mirror" })).toBe("ok friend  ports only");
    });

    // Mirroring off is said on the line, since the only other evidence is an empty port list, which is also what a
    // sandbox serving nothing looks like.
    it("says so when this device's port mirroring is switched off", () => {
        const line = pairingLine(synced({ mirroring: "off" }));
        expect(line).toContain("port mirroring off");
        expect(line).toContain("watching");
    });

    it("says it on a ports-only enrollment too, where it is the whole of what that pairing does", () => {
        expect(pairingLine({ sandboxId: "friend", mode: "mirror", mirroring: "off" })).toBe("warn friend  ports only · port mirroring off");
    });

    // Absent means on: an agent reports the field only once it has the switch, and mirroring has always been on.
    it("stays silent when mirroring is on", () => {
        expect(pairingLine(synced({ mirroring: "on" }))).not.toContain("mirroring");
    });
});

// A pid is not a pulse. The agent keeps its own tunnel listeners on the event agent, so a rejection that escapes
// it leaves the process alive with mirroring, the git bridge and file sync all stopped.
describe("agentItem", () => {
    const NOW = 1_700_000_000_000;
    const agentLine = (agent: DeviceReport["agent"], now: number): string => said(agentItem(agent, now))!;

    it("reports a stalled agent as stalled, even though the process is alive", () => {
        const pid = 4242;
        const stalledMs = AGENT_STALL_AFTER_MS + 60_000;
        const line = agentLine({ running: true, pid, lastTickAt: NOW - stalledMs }, NOW);
        expect(line).toContain(`pid ${pid}`);
        expect(line).toMatch(/^fail /);
        expect(line).toContain("stalled");
        expect(line).toContain(String(Math.round(stalledMs / 60_000)));
        expect(agentNote({ running: true, pid, lastTickAt: NOW - stalledMs }, NOW)).toContain("port mirroring");
    });

    it("reports a ticking agent as running, with how fresh the last pass is", () => {
        const pid = 4242;
        const sinceMs = 7000;
        const line = agentLine({ running: true, pid, lastTickAt: NOW - sinceMs }, NOW);
        expect(line).toContain(`pid ${pid}`);
        expect(line).toContain(`${Math.round(sinceMs / 1000)}s ago`);
    });

    // Neither a stall nor a clean bill of health: an agent too old to stamp, or one whose first pass hasn't landed.
    // Saying which is the point, since picking either lets a silent stall read as healthy.
    it("says so when no pass has been reported yet, rather than assuming either way", () => {
        const pid = 4242;
        const withoutTick = agentLine({ running: true, pid }, NOW);
        const withTick = agentLine({ running: true, pid, lastTickAt: NOW - 7000 }, NOW);
        expect(withoutTick).toContain(`pid ${pid}`);
        expect(withoutTick).not.toBe(withTick);
        expect(withoutTick).toContain("no sync pass reported yet");
        expect(agentNote({ running: true, pid }, NOW)).toContain("never reports them");
    });

    // rog, 2026-10-21: its last pairing went, the loop ended as it should, and its stamp read "FAIL agent — sync stalled"
    // for as long as the agent ran. With nothing paired no loop is owed, whatever is on disk.
    it("calls an agent with nothing paired running, never stalled", () => {
        const old = { running: true, pid: 4242, lastTickAt: NOW - AGENT_STALL_AFTER_MS - 60 * 60_000 };
        const line = said(agentItem(old, NOW, false))!;
        expect(line).toMatch(/^ok /);
        expect(line).toContain("nothing paired");
        expect(agentNote(old, NOW, false)).toBeUndefined();
    });

    it("lets a slow pass go on moving without calling it stalled, up to the agent's own restart deadline", () => {
        const slow = agentLine({ running: true, pid: 4242, lastTickAt: NOW - 5 * 60_000 }, NOW);
        expect(slow).toMatch(/^ok /);
        expect(agentLine({ running: true, pid: 4242, lastTickAt: NOW - AGENT_STALL_AFTER_MS - 1 }, NOW)).toMatch(/^fail /);
    });

    it("tells a stopped agent's reader that file sync stopped with it", () => {
        const stopped = agentLine({ running: false }, NOW);
        const running = agentLine({ running: true, pid: 4242, lastTickAt: NOW - 7000 }, NOW);
        expect(stopped).not.toBe(running);
        expect(stopped).toMatch(/^fail agent {2}not running/);
    });
});

// The machine is updated and still serving the old agent, which this output had no way to say: the version on
// its first line is the FILE's, and the agent keeps whatever build it started with.
describe("buildSkewItem and the status summary", () => {
    const buildSkewLine = (report: DeviceReport): string | undefined => said(buildSkewItem(report));
    const NOW = 1_700_000_000_000;
    const report = (agent: Omit<DeviceReport["agent"], "installed">, installed: string | undefined): DeviceReport => ({
        hostname: "radarsu-rog",
        os: "linux",
        pairings: [{ sandboxId: "work", mode: "sync", localDir: "/home/me/work", mirroring: "on" }],
        ports: [],
        agent: { ...agent, ...(installed === undefined ? {} : { installed }) },
        capturedAt: NOW,
    });
    const serving = { running: true, pid: 4242, build: "1.233.0", lastTickAt: NOW - 5000 };

    it("names both builds and the restart that closes the gap", () => {
        const line = buildSkewLine(report(serving, "1.240.0"));
        expect(line).toContain("1.233.0");
        expect(line).toContain("1.240.0");
        expect(line).toMatch(/^warn /);
    });

    it("says nothing when the agent is already on the installed build", () => {
        expect(buildSkewLine(report({ ...serving, build: "1.240.0" }, "1.240.0"))).toBeUndefined();
    });

    // An unstamped agent is the loudest case, not a missing one: the agent stamps its build into the pidfile it
    // claims, so one reporting none predates the stamp and is further behind than any build it could have named.
    it("names the machines too far behind to say which build they are on", () => {
        const unstamped = report({ running: true, pid: 4242 }, "1.240.0");
        const line = buildSkewLine(unstamped);
        expect(line).toContain("1.240.0");
        expect(line).toMatch(/^warn /);
        expect(statusSummary(4242, 0, unstamped, NOW)).toContain("OLD BUILD RUNNING");
    });

    // Silence is kept for the two kinds of genuinely not knowing: no installed agent to compare against, and a
    // working-tree build, which is not a version at all.
    it("says nothing when there is no release to be behind", () => {
        expect(buildSkewLine(report(serving, undefined))).toBeUndefined();
        expect(buildSkewLine(report({ running: true, pid: 4242 }, DEV_VERSION))).toBeUndefined();
    });

    // A stopped agent is not serving an old build, it is not serving anything, and the line above it says so louder.
    it("says nothing about a agent that is not running", () => {
        expect(buildSkewLine(report({ running: false, build: "1.233.0" }, "1.240.0"))).toBeUndefined();
    });

    // The tray reads the summary and nothing else, so the skew has to reach that one line too.
    it("ranks the skew above a healthy line and below the two failures", () => {
        const skewed = report(serving, "1.240.0");
        expect(statusSummary(4242, 0, skewed, NOW)).toContain("OLD BUILD RUNNING");
        expect(statusSummary(4242, 0, report({ ...serving, build: "1.240.0" }, "1.240.0"), NOW)).not.toContain("OLD BUILD");
        // A stalled agent outranks it: nothing is being served at all, whichever build is doing the not-serving.
        expect(statusSummary(4242, 0, report({ ...serving, lastTickAt: NOW - AGENT_STALL_AFTER_MS - 60_000 }, "1.240.0"), NOW)).toContain("STALLED");
        expect(statusSummary(undefined, 0, skewed, NOW)).toContain("NOT RUNNING");
    });
});

/* This line reports whether the machine is connected, not which scopes it carries. */
describe("linkLine", () => {
    // Scopes are beside the point for this line and are taken from the schema's own defaults rather than written
    // out here, so a scope added later can't break a test that never looks at one.
    const link = { sandboxUrl: "https://sandbox-0738cd6b5027.example.dev", id: "radarsu-omen", scopes: DeviceScopesSchema.parse({}) } as const;

    it("says connected only for a socket that is open", () => {
        expect(linkLine({ ...link, state: "open" })).toContain("connected as radarsu-omen");
        expect(linkLine({ ...link, state: "open" })).not.toContain("not connected");
    });

    it("says not connected for a link that is down, and whether anything is still trying", () => {
        expect(linkLine({ ...link, state: "connecting" })).toContain("not connected (retrying)");
        expect(linkLine({ ...link, state: "closed" })).toContain("not connected as radarsu-omen");
        expect(linkItem({ ...link, state: "closed" }).tone).toBe("fail");
        expect(linkLine({ ...link, state: "closed" })).not.toContain("retrying");
    });

    // (2026-12-04) A link waiting for its sandbox to wake is not down: the row says asleep, with no fault's glyph.
    it("says asleep, not not connected, for a link waiting for its sandbox to wake", () => {
        const asleep = linkItem({ ...link, state: "connecting", asleepSince: 1 });
        expect(asleep.tone).toBe("skip");
        expect(linkLine({ ...link, state: "connecting", asleepSince: 1 })).toContain("asleep on this computer; connects as radarsu-omen when somebody opens it");
        expect(linkLine({ ...link, state: "connecting", asleepSince: 1 })).not.toContain("not connected");
        expect(linkLine({ ...link, state: "open", asleepSince: 1 })).toContain("connected as radarsu-omen");
    });

    // An agent too old to stamp its links is the case this line must not paper over: no answer is not a yes, and
    // the reader is told which they have rather than being handed the reassuring one.
    it("says it does not know when the running agent cannot say", () => {
        const unknown = linkLine(link);
        expect(unknown).toContain("radarsu-omen");
        expect(unknown).not.toContain("connected as");
        expect(unknown).toContain("not known whether the link is up");
    });
});

// The tray reads the summary and nothing else, so a link that is down has to reach that one line too.
describe("the summary's link count", () => {
    const NOW = 1_700_000_000_000;
    const quiet: DeviceReport = {
        hostname: "radarsu-omen",
        os: "win32",
        pairings: [],
        ports: [],
        agent: { running: true, pid: 4242 },
        capturedAt: NOW,
    };

    it("counts the links that are connected, not the ones that are configured", () => {
        expect(statusSummary(4242, 2, quiet, NOW, 1)).toContain("1 of 2 sandboxes connected");
        expect(statusSummary(4242, 2, quiet, NOW, 0)).toContain("0 of 2 sandboxes connected");
        expect(statusSummary(4242, 2, quiet, NOW, 2)).toContain("2 sandboxes connected");
    });

    // (2026-12-04) A laptop whose only sandbox slept read "0 of 1 sandbox connected" all night, the sentence of a fault.
    it("counts a link waiting for its sandbox to wake apart, and not against the connected", () => {
        const asleep = (links: number, slugs: readonly string[] = []) => ({ links, slugs: new Set(slugs) });
        expect(statusSummary(4242, 1, quiet, NOW, 0, asleep(1))).toBe("1 sandbox asleep");
        expect(statusSummary(4242, 2, quiet, NOW, 1, asleep(1))).toBe("1 sandbox connected, 1 asleep");
        expect(statusSummary(4242, 3, quiet, NOW, 0, asleep(2))).toBe("0 of 1 sandbox connected, 2 asleep");
        expect(statusSummary(4242, 2, quiet, NOW, 1, asleep(0))).toBe("1 of 2 sandboxes connected");
        // Its folder moves nothing and needs nothing of the reader, so it is neither syncing nor held; the owner's pause stands.
        const folder = { sandboxId: "a-sbx", slug: "sandbox-a", mode: "sync", localDir: "/w/a" } as const;
        const synced = (pairings: DeviceReport["pairings"]): DeviceReport => ({ ...quiet, pairings });
        expect(statusSummary(4242, 1, synced([{ ...folder, heldBy: [] }]), NOW, 0, asleep(1, ["sandbox-a"]))).toBe("1 sandbox asleep");
        expect(statusSummary(4242, 1, synced([{ ...folder, heldBy: ["unreachable"] }]), NOW, 0, asleep(1, ["sandbox-a"]))).toBe("1 sandbox asleep");
        expect(statusSummary(4242, 1, synced([{ ...folder, paused: true, heldBy: ["owner"] }]), NOW, 0, asleep(1, ["sandbox-a"]))).toBe(
            "1 sandbox asleep · file sync paused for 1 sandbox",
        );
    });

    // An agent that cannot report its links keeps the sentence it always printed: the count is unknown, not zero.
    it("keeps the old wording when nothing knows", () => {
        expect(statusSummary(4242, 2, quiet, NOW)).toContain("2 sandboxes connected");
    });

    // A folder held still by a swap or paused by its owner moves nothing, so it is not counted as syncing: the tray
    // said "syncing 1 sandbox" for the quarter hour a swap held the only pairing (2026-10-25).
    it("counts only the folders whose files move as syncing", () => {
        const pairing = { sandboxId: "a", mode: "sync", localDir: "/w/a" } as const;
        const withPairings = (pairings: DeviceReport["pairings"]): DeviceReport => ({ ...quiet, pairings });
        expect(statusSummary(4242, 1, withPairings([{ ...pairing, heldBy: [] }]), NOW, 1)).toBe("1 sandbox connected · syncing 1 sandbox");
        const held = statusSummary(4242, 1, withPairings([{ ...pairing, paused: true, heldBy: ["swap"] }]), NOW, 1);
        expect(held).toBe("1 sandbox connected · file sync held for 1 sandbox");
        const mixed = withPairings([
            { ...pairing, sandboxId: "a", paused: true, heldBy: ["owner", "swap"] },
            { ...pairing, sandboxId: "b", heldBy: [] },
            { ...pairing, sandboxId: "c", paused: true },
        ]);
        expect(statusSummary(4242, 3, mixed, NOW, 3)).toBe("3 sandboxes connected · syncing 1 sandbox · file sync paused for 2 sandboxes");
    });
});

// The paths under the count, on the one output that has ever printed the word "conflict": the count was the
// whole message, but the paths are the only part anybody can act on.
describe("conflictItems", () => {
    const conflictLines = (pairing: DevicePairing): string[] => conflictItems(pairing).map((item) => said(item)!);
    const stuck = (overrides: Partial<DevicePairing> = {}): DevicePairing => ({
        sandboxId: "sandbox-0738cd6b5027-intentic-dev",
        mode: "sync",
        localDir: "/home/me/intentic/work",
        mutagenStatus: "watching",
        backupStatus: "watching",
        ...overrides,
    });

    it("says nothing at all about a pairing that has none, so a healthy machine prints what it always did", () => {
        expect(conflictLines(stuck())).toEqual([]);
        expect(conflictLines(stuck({ conflicts: 0, conflictedPaths: [] }))).toEqual([]);
    });

    it("names each stuck path and what happened to it on each side", () => {
        const lines = conflictLines(
            stuck({
                conflicts: 2,
                conflictedPaths: [
                    { path: "src/app.ts", local: "modified", sandbox: "modified" },
                    { path: "docs/notes.md", local: "deleted", sandbox: "modified" },
                ],
            }),
        ).join("\n");
        expect(lines).toContain("src/app.ts");
        expect(lines).toContain("changed here, changed in the sandbox");
        expect(lines).toContain("deleted here, changed in the sandbox");
        // And what ends it, which is the sentence the count could never carry, said under the paths.
        expect(CONFLICTS_SETTLED).toContain("making both copies the same");
    });

    // The remainder is counted against the pairing's OWN total, since two caps sit between Mutagen and this line:
    // what Mutagen reports and what the report carries.
    it("counts what it is not showing against the machine's own total", () => {
        const conflictedPaths = Array.from({ length: 12 }, (_, at) => ({ path: `f-${at}.ts` }));
        const lines = conflictLines(stuck({ conflicts: 40, conflictedPaths }));
        expect(lines.join("\n")).toContain("… and 32 more");
        // Eight paths and the tail; the sentences over and under them are the report's, said once.
        expect(lines).toHaveLength(9);
    });

    it("says in words the one conflict that has no path: the folder itself", () => {
        expect(conflictLines(stuck({ conflicts: 1, conflictedPaths: [{ path: "" }] })).join("\n")).toContain("the folder itself");
    });
});

// What the desktop app's uninstaller ends when the machine agent stays (`sync uninstall --folders`): folder sync, never
// the port mirroring that keeps sandboxes connected.
describe("folders-only uninstall", () => {
    const own: Pairing = { sandboxUrl: "https://a.example.dev/", sandboxId: "a", mode: "sync", localDir: "/home/me/intentic/a" };
    const project: Pairing = { sandboxUrl: "https://b.example.dev/", sandboxId: "b", mode: "sync", localDir: "/home/me/code/app", remoteDir: `${WORKSPACE_ROOT}/app`, project: true };
    const ports: Pairing = { sandboxUrl: "https://c.example.dev/", sandboxId: "c", mode: "mirror" };

    it("takes the pairings that sync a folder, never a mirror-only one", () => {
        expect([own, project, ports].filter(syncsAFolder)).toEqual([own, project]);
    });

    it("leaves the sandboxes whose pairing goes, and only those", () => {
        expect([...sandboxesLeft([own, project], [ports])].toSorted()).toEqual(["a", "b"]);
        expect([...sandboxesLeft([own, project, ports], [])].toSorted()).toEqual(["a", "b", "c"]);
    });
});

// (2026-10-21) A folder with a sandbox of its own takes the work its agents land by itself, as a folder attached to one
// sandbox per computer did; a workspace folder syncs both ways and has nothing to take.
describe("deliveryOf", () => {
    it("opts a project folder into delivery, and nothing else", () => {
        expect(deliveryOf({ project: true })).toEqual({ deliver: "auto" });
        expect(deliveryOf({})).toEqual({});
    });
});
