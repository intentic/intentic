import type { ManageRight } from "@intentic/sandbox-contract/schemas/members";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import { contextAs, type OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { createAuthConnections } from "../auth/connections.js";
import { createMediaTickets } from "../auth/tokens/media-tickets.js";
import { createWsTickets } from "../auth/tokens/ws-tickets.js";
import {
    memoryAccessProfiles,
    memoryMembersStore,
    memoryRolesStore,
    memoryServicesStore,
} from "../harness/route-stores.testing.js";
import { createDomainEvents } from "../seams/domain-events.js";
import { createAccessProfilesRoutes } from "./access-profiles.routes.js";
import { personActor } from "../auth/actor.js";

// A profile is a grant several people share: saving it writes every holder's row again and closes what they hold, and
// answers with the tier each now has. Whoever runs people and access writes one, never an organisation's.

const askedBy = (role: MemberTier, manages: readonly ManageRight[] = [], email = role === "owner" ? "owner@example.com" : "max@example.com"): OrpcContext =>
    contextAs(personActor({ email, tier: role, methods: ["google"], manages }), { headers: new Headers(), method: "POST", url: "/access/profiles" });

const ROLES: Role[] = [{ id: "helper", capabilities: [], workspace: { startIn: "support" } }];

const routes = () => {
    const connections = createAuthConnections();
    const revoked: (string | undefined)[] = [];
    connections.onRevoke((email) => revoked.push(email));
    const accessProfiles = memoryAccessProfiles(
        [{ id: "readers", agents: "off" }, { id: "writers", credentials: { capabilities: ["github"], secrets: [] }, roles: ["helper"] }],
        [{ id: "clerk", agents: "run", tools: { shell: false } }],
    );
    const services = {
        accessProfiles,
        services: memoryServicesStore([{ id: "bot", steward: "owner@example.com", profile: "readers" }]),
        members: memoryMembersStore([
            { email: "fay@example.com", tier: "viewer", agents: "off", profile: "readers" },
            { email: "vic@example.com", tier: "viewer" },
        ], accessProfiles),
        roles: memoryRolesStore(ROLES),
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", { connections }),
        wsTickets: createWsTickets(),
        mediaTickets: createMediaTickets(),
        events: createDomainEvents(() => undefined),
    };
    return { profiles: createAccessProfilesRoutes(services), revoked, services };
};

test("saving a profile moves its holders, closes their connections and answers their new tier", async () => {
    const { profiles, revoked, services } = routes();
    const saved = await call(profiles.save, { id: "readers", agents: "run", tools: { web: false } }, { context: askedBy("owner") });
    expect(saved).toMatchObject({ ok: true, holders: [{ email: "fay@example.com", tier: "collaborator" }] });
    expect(revoked).toEqual(["fay@example.com"]);
    expect((await services.members.list()).find((member) => member.email === "fay@example.com")).toEqual({
        email: "fay@example.com",
        tier: "collaborator",
        agents: "run",
        tools: { web: false },
        profile: "readers",
    });
});

test("whoever runs people and access writes a profile, never the one they hold, and nobody here writes an organisation's", async () => {
    const { profiles } = routes();
    await expect(call(profiles.save, { id: "readers" }, { context: askedBy("collaborator") })).rejects.toThrow("only someone who runs people and access");
    await expect(call(profiles.save, { id: "readers", agents: "off" }, { context: askedBy("maintainer") })).resolves.toMatchObject({ ok: true });
    await expect(call(profiles.save, { id: "readers", agents: "off" }, { context: askedBy("collaborator", ["people"]) })).resolves.toMatchObject({ ok: true });
    await expect(call(profiles.save, { id: "readers", agents: "off" }, { context: askedBy("viewer", ["people"], "fay@example.com") })).rejects.toThrow(
        `"readers" is the profile your own access comes from`,
    );
    await expect(call(profiles.save, { id: "clerk" }, { context: askedBy("owner") })).rejects.toThrow(`"clerk" is your organisation's profile`);
});

// Saved whole from the copy a screen read: one naming the revision it read is refused once the profile moved, so a page
// open since before never gives back what was taken since.
test("a save made from a profile that has moved since is refused with it as it stands, and nothing is written", async () => {
    const { profiles, services } = routes();
    const read = (await call(profiles.list, undefined, { context: askedBy("owner") })).profiles.find((profile) => profile.id === "writers");
    const { origin: _origin, holders: _holders, ...copy } = read ?? { id: "" };
    await call(profiles.save, { ...copy, credentials: { capabilities: [], secrets: [] } }, { context: askedBy("owner") });
    const stale = await call(profiles.save, { ...copy, label: "Writers" }, { context: askedBy("owner") }).catch((error: unknown) => error);
    expect(stale).toMatchObject({ status: 409, data: { reason: "stale", current: { id: "writers", credentials: { capabilities: [], secrets: [] } } } });
    expect(await services.accessProfiles.get("writers")).not.toHaveProperty("label");
});

test("the list names everyone each profile holds", async () => {
    const { profiles } = routes();
    const listed = (await call(profiles.list, undefined, { context: askedBy("owner") })).profiles;
    expect(Object.fromEntries(listed.map((profile) => [profile.id, profile.holders]))).toEqual({
        readers: [
            { kind: "person", id: "fay@example.com", name: "fay@example.com" },
            { kind: "bot", id: "bot", name: "bot" },
        ],
        writers: [{ kind: "role", id: "helper", name: "helper" }],
        clerk: [],
    });
});

test("a role card moves between profiles as they are stored, onto one and off every other, and off them all", async () => {
    const { profiles, services } = routes();
    const holding = async () => (await services.accessProfiles.list()).filter((profile) => profile.roles?.includes("helper") === true).map((profile) => profile.id);
    await call(profiles.hold, { role: "helper", profile: "readers" }, { context: askedBy("owner") });
    expect(await holding()).toEqual(["readers"]);
    // The move writes the card and nothing else of either.
    expect(await services.accessProfiles.get("writers")).toMatchObject({ credentials: { capabilities: ["github"], secrets: [] }, roles: [] });
    await call(profiles.hold, { role: "helper" }, { context: askedBy("owner") });
    expect(await holding()).toEqual([]);
    await expect(call(profiles.hold, { role: "helper", profile: "clerk" }, { context: askedBy("owner") })).rejects.toThrow("your organisation's profile");
    await expect(call(profiles.hold, { role: "helper", profile: "nowhere" }, { context: askedBy("owner") })).rejects.toThrow("no such shared access: nowhere");
    await expect(call(profiles.hold, { role: "helper", profile: "readers" }, { context: askedBy("viewer", ["people"], "fay@example.com") })).rejects.toThrow(
        "the profile your own access comes from",
    );
    await expect(call(profiles.hold, { role: "helper" }, { context: askedBy("collaborator") })).rejects.toThrow("only someone who runs people and access");
});

test("a profile no grant could make, or naming what is no folder, is refused", async () => {
    const { profiles } = routes();
    await expect(call(profiles.save, { id: "chat", agents: "chat" }, { context: askedBy("owner") })).rejects.toThrow("needs at least one folder");
    await expect(call(profiles.save, { id: "lost", areas: ["nowhere"] }, { context: askedBy("owner") })).rejects.toThrow("nowhere");
    await expect(call(profiles.save, { id: "guests", agents: "chat", areas: ["support/"], assistants: ["nobody"] }, { context: askedBy("owner") })).rejects.toThrow(
        "no such assistant: nobody",
    );
});

test("a profile still held by a person or a service is not deleted, and says by whom", async () => {
    const { profiles, services } = routes();
    await expect(call(profiles.remove, { id: "readers" }, { context: askedBy("owner") })).rejects.toThrow(
        `still held by fay@example.com, the service "bot"; move them off it first`,
    );
    await services.members.add("fay@example.com", { tier: "viewer", agents: "off" });
    await services.services.upsert({ id: "bot", steward: "owner@example.com" });
    await expect(call(profiles.remove, { id: "readers" }, { context: askedBy("owner") })).resolves.toEqual({ ok: true });
});
