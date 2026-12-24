import { AreaConflictSchema } from "@intentic/sandbox-contract/schemas/areas";
import { staleRefusal } from "@intentic/sandbox-contract/schemas/revisions";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import type { OrpcContext } from "../app-env.js";
import type { Caller } from "../auth/auth.js";
import { proven } from "../harness/route-client.testing.js";
import type { Services } from "../composition.js";
import { createAuthConnections } from "../auth/connections.js";
import { createMediaTickets } from "../auth/tokens/media-tickets.js";
import { createWsTickets } from "../auth/tokens/ws-tickets.js";
import { memoryAreasStore, memoryMembersStore } from "../harness/route-stores.testing.js";
import { createAreasRoutes } from "./areas.routes.js";

// An area is a grant: moving its folders changes what its holders may read, so their open streams, filtered against
// the folders read when those opened, are closed to reconnect against the new ones.

// The owner saving from the Access screen, as the middleware hands the request on.
const asOwner: OrpcContext = {
    headers: new Headers(),
    method: "POST",
    url: "/areas/save",
    identity: { email: "owner@example.com", tier: "owner" as MemberTier, methods: ["google"] },
};

const routes = () => {
    const connections = createAuthConnections();
    const revoked: (string | undefined)[] = [];
    connections.onRevoke((email) => revoked.push(email));
    const services = {
        areas: memoryAreasStore([{ id: "support", label: "Support", folders: ["support"] }]),
        members: memoryMembersStore([
            { email: "fay@example.com", tier: "collaborator", areas: ["support"] },
            { email: "vic@example.com", tier: "viewer" },
        ]),
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", { connections }),
        wsTickets: createWsTickets(),
        mediaTickets: createMediaTickets(),
    };
    return { areas: createAreasRoutes(services), revoked, services };
};

test("moving an area's folders closes its holders' streams and ends their tickets, and nobody else's", async () => {
    const { areas, revoked, services } = routes();
    const holder = services.mediaTickets.mint("support/clip.mp4", undefined, "fay@example.com").ticket;
    const other = services.mediaTickets.mint("support/clip.mp4", undefined, "vic@example.com").ticket;
    const ticket = services.wsTickets.mint({ email: "fay@example.com", tier: "collaborator" });
    await call(areas.save, { id: "support", label: "Support", folders: ["support", "faq"] }, { context: asOwner });
    expect(revoked).toEqual(["fay@example.com"]);
    // A ticket minted under the old folders opens nothing either.
    expect(services.wsTickets.redeem(ticket)).toBeUndefined();
    expect(services.mediaTickets.bound(holder)).toBeUndefined();
    expect(services.mediaTickets.bound(other)).toBe("support/clip.mp4");
});

test("someone given People & access changes any area but one they are kept to, and nobody without it changes any", async () => {
    const { areas, services } = routes();
    const saveAs = (identity: Pick<Caller, "manages" | "areas">) =>
        call(areas.save, { id: "support", folders: ["support", "finance"] }, { context: { ...asOwner, identity: { ...proven("fay@example.com", "collaborator"), ...identity } } });
    await expect(saveAs({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveAs({ manages: ["people"], areas: ["support"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await services.areas.get("support")).toMatchObject({ folders: ["support"] });
    await expect(saveAs({ manages: ["people"], areas: ["kb"] })).resolves.toMatchObject({ ok: true });
    // Held by fay: deleting it would leave her a fence that admits nothing.
    await expect(call(areas.remove, { id: "support" }, { context: asOwner })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("a relabel moves no folder and closes nothing", async () => {
    const { areas, revoked } = routes();
    await call(areas.save, { id: "support", label: "Customer support", folders: ["./support/"] }, { context: asOwner });
    expect(revoked).toEqual([]);
});

// Saved whole from the copy the Access screen read (sandbox-contract schemas/revisions.ts): a save names the revision the
// list gave, and an area another manager moved since is refused with how it now stands, nothing written or revoked.
describe("a save made from the revision the list gave", () => {
    const listed = async (areas: ReturnType<typeof routes>["areas"]) => (await call(areas.list, undefined, { context: asOwner })).areas[0];

    test("goes through, and answers the revision the list then reads", async () => {
        const { areas } = routes();
        const read = await listed(areas);
        const saved = await call(areas.save, { id: "support", label: "Support", folders: ["support", "faq"], revision: read?.revision }, { context: asOwner });
        const after = await listed(areas);
        expect(saved).toEqual({ ok: true, revision: after?.revision });
        expect(after).toMatchObject({ folders: ["support", "faq"] });
    });

    test("is refused with the area as it stands once somebody else moved it, and closes nobody's streams", async () => {
        const { areas, revoked } = routes();
        const read = await listed(areas);
        await call(areas.save, { id: "support", label: "Support", folders: ["support", "kb"] }, { context: asOwner });
        revoked.length = 0;
        const stale = await call(areas.save, { id: "support", label: "Help", folders: ["support"], revision: read?.revision }, { context: asOwner }).catch(
            (error: unknown) => error,
        );
        expect(stale).toMatchObject({
            status: 409,
            data: { reason: "stale", current: { id: "support", label: "Support", folders: ["support", "kb"], revision: (await listed(areas))?.revision } },
        });
        expect(await listed(areas)).toMatchObject({ label: "Support", folders: ["support", "kb"] });
        expect(revoked).toEqual([]);
    });

    test("is refused rather than written back into being once the area was deleted", async () => {
        const { areas, services } = routes();
        const read = await listed(areas);
        await services.areas.remove("support");
        const stale = await call(areas.save, { id: "support", folders: ["support"], revision: read?.revision }, { context: asOwner }).catch((error: unknown) => error);
        expect(stale).toMatchObject({ status: 409, data: { reason: "stale" } });
        expect(staleRefusal(AreaConflictSchema).parse(stale).data.current).toBeUndefined();
        expect(await services.areas.list()).toEqual([]);
    });
});
