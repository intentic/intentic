import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { servedModelRoles } from "../capabilities/extension-inventory/declared-roles.js";
import { createApp } from "../app.js";
import { memoryAutomationsStore } from "../automations/automations-slice.testing.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { tempWorkspace } from "../harness/route-fakes.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryRolesStore, memorySettingsStore } from "../harness/route-stores.testing.js";
import { moveRoleListsOntoSetups } from "./role-setup.js";

// (2026-12-23) A role runs on the model setup its job is on, kept with every other job's placement. What is left of the
// list each card carried until then: an older editor still sends one, and a card written before may hold one. Either is
// moved onto a setup, over the real routes and stores.

const OPUS: ModelPin = { provider: `claude`, model: `claude-opus-5-5`, effort: `high` };
const HAIKU: ModelPin = { provider: `claude`, model: `claude-haiku-5-5` };
const studio: Role = { id: `studio`, label: `X studio`, capabilities: [] };

const harness = (roles: Role[], settings: Partial<SandboxSettings> = {}) => {
    const deps = services({
        workspace: tempWorkspace([]),
        roles: memoryRolesStore(roles),
        automations: memoryAutomationsStore([]),
        sandboxSettings: memorySettingsStore(settings),
    });
    const client = clientFor(createApp(deps));
    return {
        deps,
        client,
        card: async (id = `studio`) => deps.roles.get(id),
        settings: async () => deps.sandboxSettings.get(),
        on: async (id = `studio`) => (await client.settings.modelRoles()).worn?.find((role) => role.role === id)?.on,
    };
};
// Every setup there may be, none of them holding a list these tests send.
const FULL = Array.from({ length: 20 }, (_, index) => ({ id: `setup-${String(index + 1)}`, name: `S${String(index)}`, pins: [{ ...OPUS, effort: `e${String(index)}` }] }));

describe(`a list sent with a save`, () => {
    test(`goes onto the setup already holding exactly it, and off the card`, async () => {
        const { client, card, settings, on } = harness([studio], { modelSetups: [{ id: `setup-1`, name: `Reviews`, pins: [OPUS] }], roleSetups: { "commit-message": `low` } });
        await client.roles.save({ ...studio, models: [OPUS] });
        expect(await on()).toBe(`setup-1`);
        expect(await card()).not.toHaveProperty(`models`);
        expect((await settings()).modelSetups).toHaveLength(1);
        expect((await settings()).roleSetups).toEqual({ "commit-message": `low`, "role-studio": `setup-1` });
    });

    test(`else onto a new one named after the role, every other job written down where it ran`, async () => {
        const { client, settings, on } = harness([studio]);
        await client.roles.save({ ...studio, models: [HAIKU] });
        expect(await on()).toBe(`setup-1`);
        expect((await settings()).modelSetups).toEqual([{ id: `setup-1`, name: `X studio`, pins: [HAIKU] }]);
        expect((await settings()).roleSetups).toMatchObject({ "commit-message": `low`, "role-studio": `setup-1` });
    });

    test(`moves nothing when the save itself is refused as stale`, async () => {
        const { client, card, settings } = harness([studio]);
        const [listed] = (await client.roles.list()).roles;
        await client.roles.save({ ...studio, brief: `Changed meanwhile.` });
        expect(await errorCode(client.roles.save({ ...studio, models: [HAIKU], revision: listed!.revision }))).toBe(`CONFLICT`);
        expect((await card())?.brief).toBe(`Changed meanwhile.`);
        expect((await settings()).modelSetups).toEqual([]);
        expect((await settings()).roleSetups).toBeUndefined();
    });

    test(`is refused, saying so, when there is no room for another setup`, async () => {
        const { client, card } = harness([studio], { modelSetups: FULL, roleSetups: {} });
        await expect(client.roles.save({ ...studio, brief: `New.`, models: [HAIKU] })).rejects.toThrow(/already has 20 rungs/);
        expect((await card())?.brief).toBeUndefined();
    });
});

test(`a save naming no list leaves the role where it is`, async () => {
    const { client, on } = harness([studio], { roleSetups: { "role-studio": `high` } });
    await client.roles.save({ ...studio, brief: `Posts and replies.` });
    expect(await on()).toBe(`high`);
});

test(`a removed role's place goes with it, so a later role of its id starts on the chat's model`, async () => {
    const { client, settings } = harness([studio], { roleSetups: { "commit-message": `low`, "role-studio": `high` } });
    await client.roles.remove({ id: `studio` });
    expect((await settings()).roleSetups).toEqual({ "commit-message": `low` });
});

describe(`the lists cards held before, as the daemon starts`, () => {
    test(`go onto setups, two roles with one list sharing one, and are moved once`, async () => {
        const { deps, card, settings, on } = harness([
            { ...studio, models: [OPUS] },
            { id: `shorts`, capabilities: [], models: [OPUS] },
            { id: `plain`, capabilities: [] },
        ]);
        await moveRoleListsOntoSetups(deps, () => servedModelRoles(deps));
        expect([await on(`studio`), await on(`shorts`), await on(`plain`)]).toEqual([`setup-1`, `setup-1`, undefined]);
        expect((await settings()).modelSetups).toEqual([{ id: `setup-1`, name: `X studio`, pins: [OPUS] }]);
        expect(await card()).toEqual(studio);
        await moveRoleListsOntoSetups(deps, () => servedModelRoles(deps));
        expect((await settings()).modelSetups).toHaveLength(1);
    });

    test(`stay on the card while there is no room, and an edit of something else keeps them`, async () => {
        const { deps, client, card } = harness([{ ...studio, models: [HAIKU] }], { modelSetups: FULL, roleSetups: {} });
        await moveRoleListsOntoSetups(deps, () => servedModelRoles(deps));
        expect((await card())?.models).toEqual([HAIKU]);
        await client.roles.save({ ...studio, models: [HAIKU], brief: `Edited.` });
        expect(await card()).toEqual({ ...studio, brief: `Edited.`, models: [HAIKU] });
    });
});
