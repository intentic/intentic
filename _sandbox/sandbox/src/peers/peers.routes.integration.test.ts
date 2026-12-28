import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { peersContract } from "@intentic/sandbox-contract/contracts/peers.contract";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { collect, errorCode, routesClient } from "../harness/route-client.testing.js";
import { fileStandingKeys } from "../hosts/enrollment/standing-keys.js";
import { createPeersRoutes } from "./peers.routes.js";
import { redeemCodes } from "./redeem-codes.js";

// What a person does with the peers of a door: mint a pairing for one, and drop one.
const peers = (publicUrl = "https://one.intentic.dev") => {
    const hungUp: string[] = [];
    // One paired computer, one browser and one runner, each door's store answering for its own.
    const store = (paired: string) => ({
        cardFor: (id: string) => id,
        mintPairing: () => ({ token: "pair-token", expiresIn: 600 }),
        revoke: async (id: string) => id === paired,
    });
    const hub = { disconnect: (id: string, reason: string) => void hungUp.push(`${id}: ${reason}`) };
    const services = unstubbed<Services>("services", {
        auth: undefined,
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [
                { id: "laptop", kind: "device", config: {} },
                { id: "brave", kind: "webext", config: {} },
            ] as unknown as Awaited<ReturnType<Services["capabilities"]["list"]>>,
        }),
        redeemCodes: redeemCodes(),
        config: { ...testConfig, sandbox: { ...testConfig.sandbox, publicUrl } },
        standingKeys: fileStandingKeys(mkdtempSync(join(tmpdir(), "peers-routes-"))),
        hosts: unstubbed<Services["hosts"]>("hosts", store("laptop")),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", { ...hub, client: () => undefined, offline: (id) => `${id} is not connected` }),
        webexts: unstubbed<Services["webexts"]>("webexts", store("brave")),
        webextHub: unstubbed<Services["webextHub"]>("webextHub", hub),
        phones: unstubbed<Services["phones"]>("phones", store("pixel")),
        phoneHub: unstubbed<Services["phoneHub"]>("phoneHub", hub),
        runners: unstubbed<Services["runners"]>("runners", {
            ...store("omen"),
            list: async () => [{ id: "omen", host: "laptop" }, { id: "stray" }] as unknown as Awaited<ReturnType<Services["runners"]["list"]>>,
        }),
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", hub),
    });
    return { services, hungUp, client: routesClient(peersContract, createPeersRoutes(services)) };
};

// The install command of the device door carries a short code; its token stays exactly as before, and a door without a
// code answers the token alone.
test("a computer's pairing answers a short code that redeems for its token", async () => {
    const { services, client } = peers();
    const answer = await client.pairHost({ query: { id: "laptop" } });
    expect(answer).toMatchObject({ token: "pair-token", expiresIn: 600 });
    expect(services.redeemCodes.redeem(answer.code ?? "")).toEqual({ kind: "device", pairToken: "pair-token" });
});

test("a browser's pairing answers its token alone", async () => {
    expect(await peers().client.pairBrowser({ query: { id: "brave" } })).toEqual({ token: "pair-token", expiresIn: 600 });
});

test("a pairing is minted only for a card there is; a runner's names what it becomes", async () => {
    const { client } = peers();
    expect(await errorCode(client.pairHost({ query: { id: "nobody" } }))).toBe("NOT_FOUND");
    expect(await errorCode(client.pairRunner({ query: { id: "" } }))).toBe("BAD_REQUEST");
    expect(await client.pairRunner({ query: { id: "omen" } })).toEqual({ token: "pair-token", expiresIn: 600 });
});

test("a computer's standing key answers the file its install medium carries, and cutting the computer off ends it", async () => {
    const { services, client } = peers();
    const kept = await client.keepHost({ query: { id: "laptop" } });
    expect(kept).toEqual({ sandbox: "https://one.intentic.dev", key: expect.stringMatching(/^isk_.{40,}$/) });
    expect(await services.standingKeys.find(kept.key)).toEqual({ card: "laptop", several: false });
    const office = await client.keepHost({ query: { id: "laptop", several: "true" } });
    expect([await services.standingKeys.find(kept.key), await services.standingKeys.find(office.key)]).toEqual([undefined, { card: "laptop", several: true }]);
    expect(await errorCode(client.keepHost({ query: { id: "nobody" } }))).toBe("NOT_FOUND");
    await client.removeHost({ id: "laptop" });
    expect(await services.standingKeys.find(office.key)).toBeUndefined();
});

test("a sandbox nobody can reach saves no key file, and leaves the key a computer has", async () => {
    const { services, client } = peers("");
    const held = await services.standingKeys.mint("laptop");
    expect(await errorCode(client.keepHost({ query: { id: "laptop" } }))).toBe("CONFLICT");
    expect(await services.standingKeys.find(held)).toEqual({ card: "laptop", several: false });
});

test("dropping a peer hangs up on it, and one never enrolled is a 404", async () => {
    const { client, hungUp } = peers();
    expect(await client.removeHost({ id: "laptop" })).toEqual({ ok: true });
    expect(hungUp).toEqual(["laptop: this device's access was revoked"]);
    expect(await errorCode(client.removeBrowser({ id: "gone" }))).toBe("NOT_FOUND");
});

// (2026-12-28) Both were steps of the Devices view alone, so an agent had no one call for either.
test("a runner is added on a computer that is connected, and taken down where this sandbox knows it runs", async () => {
    const { client } = peers();
    const ends = async (stream: Promise<AsyncIterable<unknown>>) => collect(await stream).then(() => undefined, (error: Error) => error.message);
    expect(await ends(client.addRunner({ host: "laptop", name: "build" }))).toContain("laptop is not connected");
    expect(await ends(client.takeDownRunner({ id: "omen" }))).toContain("laptop is not connected");
    expect(await ends(client.takeDownRunner({ id: "gone" }))).toContain("no such runner");
    expect(await ends(client.takeDownRunner({ id: "stray" }))).toContain("does not know which computer");
});
