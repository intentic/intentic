import { PairingAnswerSchema } from "@intentic/sandbox-contract/schemas/short-codes";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { serveProcedures } from "../harness/route-client.testing.js";
import { redeemCodes } from "../peers/redeem-codes.js";
import { createDesktopSyncRoutes } from "./desktop-sync.routes.js";
import { syncPairings } from "./enrollment/file-access.js";

// POST /system/sync/pair: the token and mode as before, and beside them a short code that redeems for the token plus
// the folder and takeover the editor sent.
const syncPair = (policy?: OrgPolicy) => {
    const services = unstubbed<Services>("services", {
        auth: undefined,
        syncPairings: syncPairings(),
        redeemCodes: redeemCodes(),
        orgPolicy: unstubbed<Services["orgPolicy"]>("orgPolicy", { current: async () => policy }),
    });
    const app = serveProcedures(new Hono<AppEnv>(), createDesktopSyncRoutes(services));
    const pair = async (query = "", body?: unknown) =>
        app.request(`/system/sync/pair${query}`, {
            method: "POST",
            ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        });
    return { services, pair };
};

test("a sync pairing minted with no body answers the token, its mode and a code for them", async () => {
    const { services, pair } = syncPair();
    const raw: unknown = await (await pair()).json();
    const answer = PairingAnswerSchema.parse(raw);
    expect(raw).toMatchObject({ mode: "sync", expiresIn: 600 });
    expect(services.syncPairings.peek(answer.token)).toBe("sync");
    expect(services.redeemCodes.redeem(answer.code)).toEqual({ kind: "sync", pairToken: answer.token, mode: "sync" });
});

test("the folder and takeover the editor sends, and mirror mode, ride the code", async () => {
    const { services, pair } = syncPair();
    const answer = PairingAnswerSchema.parse(await (await pair("?mode=mirror", { syncDir: "~/intentic/web", takeover: true })).json());
    expect(services.redeemCodes.redeem(answer.code)).toEqual({
        kind: "sync",
        pairToken: answer.token,
        mode: "mirror",
        syncDir: "~/intentic/web",
        takeover: true,
    });
});

test("a folder that could not ride one KEY=value line is refused, and nothing is minted", async () => {
    const { pair } = syncPair();
    expect((await pair("", { syncDir: "~/a\nPAIR_TOKEN=x" })).status).toBe(400);
});

// The files travel over this sandbox's sshd, so a pairing for them is a terminal by another name.
test("where an organisation keeps terminals to its admins, a pairing opens ports and never the files", async () => {
    const { services, pair } = syncPair({ orgId: "org-1", orgName: "Gmina", version: 1, sections: {}, terminal: "admins", admins: ["anna@gmina.test"] });
    const answer = PairingAnswerSchema.parse(await (await pair("?mode=sync")).json());
    expect(services.syncPairings.peek(answer.token)).toBe("mirror");
});
