import { WORKSPACE_ROOT } from "@intentic/constants";
import { type HostEnrollmentAnswer, HostEnrollmentAnswerSchema, SshHostKeySchema, type SyncEnrollmentAnswer, SyncEnrollmentAnswerSchema } from "@intentic/sandbox-contract/schemas/devices";
import { stubGlobal } from "@intentic/testing/bun";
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
        expect(asked).toEqual(Array.from({ length: 3 }, () => "/system/hosts/enroll"));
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

    // --sandbox is spelled one way on every command: an id, the fragment a human would type, or the address setup named.
    it.each([
        [undefined, state.pairings],
        ["sandbox-bce57bb9fe3b-intentic-dev", [second]],
        ["0738", [first]],
        ["https://sandbox-0738cd6b5027-intentic-dev/", [first]],
    ])("selects by %s", (named, selected) => {
        expect(selectPairings(state, named)).toEqual([...selected]);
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
