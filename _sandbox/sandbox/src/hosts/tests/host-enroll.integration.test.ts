import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceFacts, derivedMachineId, HOST_NATIVE_ENVIRONMENT } from "@intentic/sandbox-contract/schemas/hosts";
import { HostEnrollmentAnswerSchema, SyncEnrollmentAnswerSchema } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import { stubEnv } from "@intentic/testing/bun";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { rejectForbidden } from "../../harness/route-client.testing.js";
import { burnsAt, type SyncMode, syncPairConsumedDocument } from "../../peers/enrollment.js";
import { createPeerHub } from "../../peers/peer-hub.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { deviceHandler } from "../../capabilities/handlers/device.handler.js";
import { deviceRows } from "../device-reports.js";
import { fileInstalls, grantFiles, noteInstall, syncPairings, verifySyncToken } from "../enrollment/file-access.js";
import type { HostGuardDeps } from "../host-guard-deps.js";
import { HOST_PEER, type HostClient, hostConnections, hostPeerRoutes, hostSummaries } from "../host-peer.js";
import { enrollKey } from "../enrollment/install-doors.js";
import { fileStandingKeys } from "../enrollment/standing-keys.js";

// (2026-10-20) A DEVICE PAIRING IS REDEEMED WITH THE MACHINE'S OWN ID, so its record is that computer's from its first
// write. Before, the route took no body and the record held the card's derived id until the agent connected and answered
// `describe`, and a computer paired that moment was two machine cards until then. Stood up on the real store and the real
// host routes; only the hub is empty (nothing has connected) and the card list is given.

const ROG = "m-rog-0123456789";
const ON_ROG = { machineId: ROG, environment: HOST_NATIVE_ENVIRONMENT };

const world = () => {
    // authorized_keys is derived from the records; HOME stays a temp dir so no suite touches the real one.
    stubEnv("HOME", mkdtempSync(join(tmpdir(), "host-enroll-home-")));
    const historyRoot = mkdtempSync(join(tmpdir(), "host-enroll-"));
    const hosts = filePeerStore(historyRoot, HOST_PEER.store);
    const hostHub = createPeerHub<HostClient, { version: string }, DeviceFacts, DeviceScopes>(HOST_PEER.hub, { warn: () => {} });
    const cards = [{ kind: "device", id: "rog", config: { platform: "windows" } }];
    const services = unstubbed<Services>("services", {
        hosts,
        hostHub,
        syncPairings: syncPairings(burnsAt(syncPairConsumedDocument, historyRoot)),
        standingKeys: fileStandingKeys(historyRoot),
        config: { ...testConfig, historyRoot },
        // Nobody is the owner here: past a pairing, no door opens.
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", { authorize: rejectForbidden, authorizeOwner: rejectForbidden }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            // SAFETY: a device card is read only for its kind, id and platform here (hostSummaries).
            list: async () => cards as Awaited<ReturnType<Services["capabilities"]["list"]>>,
            upsert: async (card) => void cards.push(card as (typeof cards)[number]),
        }),
    });
    const app = new Hono<AppEnv>()
        .post("/enroll", hostPeerRoutes(services, unstubbed<HostGuardDeps>("guards", {})).enroll)
        .post("/authorized-key", (c) => enrollKey(c, services));
    // Redeems a fresh pairing for `id`, sending `body` as the agent would (nothing at all for an agent older than it).
    const redeem = async (id: string, body?: string): Promise<Response> => {
        const headers = new Headers({ "x-intentic-pair": hosts.mintPairing(id).token });
        const init: RequestInit = { method: "POST", headers };
        if (body !== undefined) {
            headers.set("content-type", "application/json");
            init.body = body;
        }
        return await app.request("/enroll", init);
    };
    const machineIdOf = async (id: string): Promise<string | undefined> => (await hosts.list()).find((entry) => entry.id === id)?.machineId;
    // The Devices screen's rows: this card's connections, and whatever syncs beside them.
    const rows = async () =>
        deviceRows(
            hostConnections(await hostSummaries(services)).map((host) => ({ host, result: { gap: "offline" } as const })),
            await fileInstalls(services),
        );
    // An agent at either door with a pairing and what it says of itself.
    const at = async (door: "/enroll" | "/authorized-key", pair: string, body: object, takeover = false): Promise<Response> =>
        await app.request(door, {
            method: "POST",
            headers: { "content-type": "application/json", "x-intentic-pair": pair, ...(takeover ? { "x-intentic-sync-takeover": "1" } : {}) },
            body: JSON.stringify(body),
        });
    // Setup's one token, armed at both doors as the container's env arms it at boot.
    const setup = async (mode: SyncMode = "sync"): Promise<string> => {
        await hosts.seedPairing("rog", "setup-token");
        await services.syncPairings.arm("setup-token", mode);
        return "setup-token";
    };
    const filesOf = async (token: string) => await verifySyncToken(services, token, false);
    return { cards, hosts, redeem, machineIdOf, rows, services, at, setup, filesOf };
};

test("a redeem that says which computer it is records that machine, and takes over the record it synced under at once", async () => {
    const { redeem, machineIdOf, rows, services, filesOf } = world();
    const { token } = await grantFiles(services, { key: "ssh-ed25519 AAAArog radarsu-rog", mode: "sync" }, ON_ROG);
    const response = await redeem("rog", JSON.stringify(ON_ROG));

    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ id: "rog", card: "rog", ...ON_ROG, token: expect.any(String) });
    expect(await machineIdOf("rog")).toBe(ROG);
    // One machine card, before the agent has connected even once, and its sync goes on under the token it had.
    const listed = await rows();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ hostId: "rog", machineId: ROG, sync: { machine: "rog", mode: "sync" } });
    expect(await filesOf(token)).toEqual({ kind: "enrolled", id: "rog", card: "rog", files: "sync" });
});

// The older agent's fallback: exactly as before, the placeholder until the agent says its id at connect.
test.each([
    ["no body", undefined],
    ["a body that is not JSON", "not json"],
    ["a body that is not an identity", JSON.stringify({ machineId: 42 })],
    ["a derived id, which is no identity", JSON.stringify({ machineId: derivedMachineId("omen") })],
    // Its machine id under another install's record would join, and supersede, that install's keys.
    ["an identity naming another environment than the pairing's", JSON.stringify({ machineId: ROG, environment: "wsl:archlinux" })],
])("a redeem with %s still enrolls, under the card's placeholder until the agent connects", async (_, body) => {
    const { redeem, machineIdOf, rows, services } = world();
    await grantFiles(services, { key: "ssh-ed25519 AAAArog radarsu-rog", mode: "sync" }, ON_ROG);
    const response = await redeem("rog", body);

    expect(response.status).toBe(200);
    expect(await machineIdOf("rog")).toBe(derivedMachineId("rog"));
    expect((await rows()).map((row) => row.hostId)).toEqual(["rog", undefined]);
});

// The same dedupe a connect runs (host-dedupe.ts), now at the redeem: the computer re-paired under a new card name
// overwrote its old link, so the old key is one nothing can present again.
test("a redeem that says which computer it is drops the older offline key of that same install at once", async () => {
    const { hosts, redeem } = world();
    await hosts.enroll(hosts.mintPairing("radarsu-rog").token);
    await hosts.amend("radarsu-rog", { machineId: ROG });
    await hosts.enroll(hosts.mintPairing("rog::wsl:archlinux").token);
    await hosts.amend("rog::wsl:archlinux", { machineId: ROG });

    await redeem("rog", JSON.stringify({ machineId: ROG, environment: HOST_NATIVE_ENVIRONMENT }));
    expect((await hosts.list()).map((entry) => entry.id)).toEqual(["rog::wsl:archlinux", "rog"]);
});

test("a connect never replaces a machine id an agent said with a derived one", async () => {
    const { redeem, machineIdOf, services } = world();
    await redeem("rog", JSON.stringify({ machineId: ROG }));
    await noteInstall(services, "rog", { machineId: derivedMachineId("rog") });
    expect(await machineIdOf("rog")).toBe(ROG);
});

// ONE PAIRING, AND WHATEVER IT IS GOOD FOR (install-doors.ts): setup's carries both of an install's grants, Enable sync's the
// files alone, a card's Connect the device door alone.
describe("an agent that sends its key", () => {
    const KEY = "ssh-ed25519 AAAArog ROG";
    const enrolled = async (response: Response) => HostEnrollmentAnswerSchema.parse(await response.json());

    it("gets both grants for setup's one pairing: one record, one token at both doors, and the pairing is spent", async () => {
        const { hosts, services, at, setup, filesOf } = world();
        const pair = await setup();
        const answer = await enrolled(await at("/enroll", pair, { key: KEY, ...ON_ROG }));

        expect(answer).toMatchObject({ id: "rog", card: "rog", mode: "sync" });
        const who = { kind: "enrolled", id: "rog", card: "rog" } as const;
        expect([await hosts.verify(answer.token), await filesOf(answer.token)]).toEqual([who, { ...who, files: "sync" }]);
        expect((await hosts.records()).value).toHaveLength(1);
        expect((await at("/enroll", pair, { key: "ssh-ed25519 AAAAother other", ...ON_ROG })).status).toBe(401);
        // Nor does the next boot arm it again, at either door.
        expect([await hosts.seedPairing("rog", pair), await services.syncPairings.arm(pair, "sync")]).toEqual([false, false]);
    });

    // Setup goes on past its enrollment and can fail there; its retry enrolls again with the pairing it redeemed.
    it("may enroll the same key again with it within the window, and keeps the device door it was given", async () => {
        const { hosts, at, setup, filesOf } = world();
        const pair = await setup();
        const first = await enrolled(await at("/enroll", pair, { key: KEY, ...ON_ROG }));
        const again = await enrolled(await at("/enroll", pair, { key: KEY, ...ON_ROG }));

        expect(again).toMatchObject({ id: "rog", mode: "sync" });
        expect((await filesOf(again.token)).kind).toBe("enrolled");
        expect(await hosts.verify(first.token)).toMatchObject({ kind: "enrolled", id: "rog" });
        // The retry was granted the files, which is all a spent pairing is still good for.
        expect((await hosts.verify(again.token)).kind).toBe("unknown");
    });

    // All a member below maintainer may enroll (desktop-sync.routes.ts): ports alone, and no device card.
    it("gets the files alone from a mirror pairing: no card, and a token no device door opens to", async () => {
        const { hosts, services, at, filesOf } = world();
        const answer = await enrolled(await at("/enroll", services.syncPairings.mint("mirror").token, { key: KEY, ...ON_ROG }));

        expect(answer).toMatchObject({ id: "files:ROG", mode: "mirror" });
        expect(answer.card).toBeUndefined();
        expect((await filesOf(answer.token)).kind).toBe("enrolled");
        expect(await hosts.verify(answer.token)).toEqual({ kind: "unknown" });
        expect(await hosts.list()).toEqual([]);
        expect((await fileInstalls(services)).map(({ sync }) => sync.mode)).toEqual(["mirror"]);
    });

    it("gets the device door alone from a card's own pairing, whatever key it sent", async () => {
        const { hosts, services, at } = world();
        const answer = await enrolled(await at("/enroll", hosts.mintPairing("rog").token, { key: KEY, ...ON_ROG }));

        expect(answer.mode).toBeUndefined();
        expect((await hosts.verify(answer.token)).kind).toBe("enrolled");
        expect(await fileInstalls(services)).toEqual([]);
    });

    it("is told who syncs these files already, spends nothing by it, and takes over when it says so", async () => {
        const { hosts, services, at, setup, filesOf } = world();
        const { token: held } = await grantFiles(services, { key: "ssh-ed25519 AAAAomen omen", mode: "sync" }, {});
        const pair = await setup();

        const refused = await at("/enroll", pair, { key: KEY, ...ON_ROG });
        expect([refused.status, await refused.json()]).toEqual([423, { error: "sync already active", machine: "omen" }]);
        expect(await hosts.list()).toEqual([]);

        expect((await at("/enroll", pair, { key: KEY, ...ON_ROG }, true)).status).toBe(200);
        expect(await filesOf(held)).toEqual({ kind: "unknown" });
    });

    it("is refused a key sshd could not read, with the pairing left for a retry", async () => {
        const { at, setup } = world();
        const pair = await setup();
        expect((await at("/enroll", pair, { key: "ssh-ed25519 AAAA rog\nssh-rsa BBBB smuggled" })).status).toBe(400);
        expect((await at("/enroll", pair, { key: KEY })).status).toBe(200);
    });
});

// A COMPUTER WHOSE SYSTEM IS INSTALLED ANEW EVERY TIME (standing-keys.ts): its disk forgot the token and the machine id.
describe("a standing key", () => {
    const KEY = "ssh-ed25519 AAAArog ROG";
    const online = (services: Services, id: string) => jest.spyOn(services.hostHub, "online").mockImplementation((asked) => asked === id);

    it("connects the same card after each new install, and the last install's token stops working", async () => {
        const { hosts, services, at } = world();
        const key = await services.standingKeys.mint("rog");
        const install = async (machineId: string) => HostEnrollmentAnswerSchema.parse(await (await at("/enroll", key, { key: KEY, machineId })).json());
        const first = await install("m-rog-first-install");
        const second = await install("m-rog-second-install");

        expect([first.id, second.id, second.mode]).toEqual(["rog", "rog", undefined]);
        expect((await hosts.list()).map(({ id, machineId }) => [id, machineId])).toEqual([["rog", "m-rog-second-install"]]);
        expect([(await hosts.verify(first.token)).kind, (await hosts.verify(second.token)).kind]).toEqual(["unknown", "enrolled"]);
        // The device door is all it opens, whatever key the agent sent.
        expect(await fileInstalls(services)).toEqual([]);
    });

    it("does not push out a computer that is connected", async () => {
        const { hosts, services, at } = world();
        const key = await services.standingKeys.mint("rog");
        const { token } = HostEnrollmentAnswerSchema.parse(await (await at("/enroll", key, ON_ROG)).json());
        online(services, "rog");

        expect((await at("/enroll", key, { machineId: "m-somebody-else" })).status).toBe(409);
        expect((await hosts.verify(token)).kind).toBe("enrolled");
    });

    it("ends with the next one minted, follows its card's new name, and goes when the card does", async () => {
        const { services, at } = world();
        const last = await services.standingKeys.mint("rog");
        const key = await services.standingKeys.mint("rog");
        expect((await at("/enroll", last, ON_ROG)).status).toBe(401);

        await services.standingKeys.relabel("rog", "gaming");
        expect(HostEnrollmentAnswerSchema.parse(await (await at("/enroll", key, ON_ROG)).json()).id).toBe("gaming");
        await services.standingKeys.drop("gaming");
        expect((await at("/enroll", key, ON_ROG)).status).toBe(401);
    });
});

// ONE STICK, MANY COMPUTERS (card-per-computer.ts): Intentic OS names the computer alike after every install.
describe("a standing key for several computers", () => {
    beforeEach(() => {
        // The skill it writes is the device handler's own suite's.
        jest.spyOn(deviceHandler, "apply").mockImplementation(async function* () {});
    });

    it("gives each its own card with the first one's switches, and the same card back after another install", async () => {
        const { cards, services, at } = world();
        const key = await services.standingKeys.mint("rog", true);
        const install = async (machineId: string) => HostEnrollmentAnswerSchema.parse(await (await at("/enroll", key, { machineId, environment: HOST_NATIVE_ENVIRONMENT })).json()).id;
        // Two at once, as from two sticks with the one file: either may be the first.
        const [one, two] = await Promise.all([install("m-desk-one"), install("m-desk-two")]);
        expect([one, two].toSorted()).toEqual(["rog", "rog-2"]);
        expect([await install("m-desk-three"), await install("m-desk-two"), await install("m-desk-one"), await install("m-desk-three")]).toEqual(["rog-3", two, one, "rog-3"]);
        expect(cards.map(({ id, config }) => [id, config.platform])).toEqual([
            ["rog", "windows"],
            ["rog-2", "windows"],
            ["rog-3", "windows"],
        ]);
    });

    it("leaves a computer that is connected alone, and one that does not say which it is to the key's own card", async () => {
        const { cards, services, at } = world();
        const key = await services.standingKeys.mint("rog", true);
        await at("/enroll", key, ON_ROG);
        jest.spyOn(services.hostHub, "online").mockImplementation((asked) => asked === "rog");
        expect([(await at("/enroll", key, ON_ROG)).status, (await at("/enroll", key, {})).status]).toEqual([409, 409]);
        expect(cards).toHaveLength(1);
        expect((await at("/enroll", key, { machineId: "m-desk-two" })).status).toBe(200);
    });
});

// An agent from before 1.468.0 asks at two doors, one after the other, with the one token setup now hands out twice.
test("an agent that asks for each grant at its own door ends up with one record, and a token for each", async () => {
    const { hosts, at, setup, filesOf } = world();
    const pair = await setup();
    const files = SyncEnrollmentAnswerSchema.parse(await (await at("/authorized-key", pair, { key: "ssh-ed25519 AAAArog ROG", ...ON_ROG })).json());
    const device = HostEnrollmentAnswerSchema.parse(await (await at("/enroll", pair, ON_ROG)).json());

    expect((await hosts.records()).value.map(({ id }) => id)).toEqual(["rog"]);
    expect((await filesOf(files.syncToken ?? "")).kind).toBe("enrolled");
    expect((await hosts.verify(device.token)).kind).toBe("enrolled");
    expect((await hosts.verify(files.syncToken ?? "")).kind).toBe("unknown");
});
