import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type ServedSettings, ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { computed, effectScope, nextTick, ref } from "vue";
import type { PickAction } from "../conversations/session/selectionReducer";
import { useWornModel, type WornModelSeam } from "./useWornModel";

// (2026-12-23) What a role puts on a chat: the model its setup opens on, whichever of the two ways it was put on.

const settings = ref<ServedSettings | undefined>();
const roles = ref<Role[]>([]);

// Claude connected; `spent` is what the accounts' readings call out of allowance.
const spent = new Set<string>();
const read = { connected: jest.fn(), latest: jest.fn() };
const seam: WornModelSeam = {
    settings: computed(() => settings.value),
    roles,
    sources: ref([{ provider: `claude`, ready: true, models: [`claude-haiku-5-5`, `claude-opus-5-5`, `claude-sonnet-5`] }]),
    opening: (chain) => chain.find((pin) => !spent.has(pin.model)) ?? chain[0],
    readConnected: read.connected,
    readLatest: read.latest,
};

const OPUS: ModelPin = { provider: `claude`, model: `claude-opus-5-5`, effort: `high`, account: `work` };
const SONNET: ModelPin = { provider: `claude`, model: `claude-sonnet-5` };
const maya: Role = { id: `maya`, capabilities: [] };

const wear = (role: Role): PickAction[] => {
    const applied: PickAction[] = [];
    const scope = effectScope(true);
    const had = scope.run(() => useWornModel(seam).wearModelOf({ apply: (action: PickAction) => void applied.push(action) }, role));
    scope.stop();
    expect(had).toBe(applied.length > 0);
    return applied;
};

beforeEach(() => {
    roles.value = [maya];
    settings.value = ServedSettingsSchema.parse({ modelSetups: [{ id: `setup-1`, name: `Care`, pins: [OPUS, SONNET] }], roleSetups: { "role-maya": `setup-1` } });
    spent.clear();
    read.connected.mockClear();
    read.latest.mockClear();
});

test(`a role on a setup puts its first model on, then the account that entry names`, () => {
    expect(wear(maya)).toEqual([
        { kind: `wearModel`, pin: OPUS },
        { kind: `set`, picks: { account: `work` } },
    ]);
});

test(`the setup's next model answers while the first is out of allowance`, () => {
    spent.add(OPUS.model);
    expect(wear(maya)).toEqual([{ kind: `wearModel`, pin: SONNET }]);
});

test(`a role on none, or before the settings are read, leaves the chat's model alone`, () => {
    settings.value = ServedSettingsSchema.parse({ roleSetups: {} });
    expect(wear(maya)).toEqual([]);
    settings.value = undefined;
    expect(wear(maya)).toEqual([]);
});

test(`a role on a preset nobody edited reads the connected catalogs, which it is worked out from`, () => {
    settings.value = ServedSettingsSchema.parse({ roleSetups: { "role-maya": `high` } });
    expect(wear(maya)).toEqual([{ kind: `wearModel`, pin: { provider: `claude`, model: `claude-opus-5-5` } }]);
    expect(read.connected).toHaveBeenCalledTimes(1);
});

test(`a provider that turns out connected after the cards were read has its catalog asked for too`, async () => {
    const connected = ref(0);
    const asked = jest.fn(() => void connected.value);
    settings.value = ServedSettingsSchema.parse({ roleSetups: { "role-maya": `high` } });
    const scope = effectScope(true);
    scope.run(() => useWornModel({ ...seam, readConnected: asked }));
    expect(asked).toHaveBeenCalledTimes(1);
    connected.value = 1;
    await nextTick();
    expect(asked).toHaveBeenCalledTimes(2);
    scope.stop();
});

test(`a card from a daemon that still keeps the list on it runs on that list`, () => {
    const card = { ...maya, models: [SONNET] };
    roles.value = [card];
    settings.value = ServedSettingsSchema.parse({});
    expect(wear(card)).toEqual([{ kind: `wearModel`, pin: SONNET }]);
    expect(read.connected).not.toHaveBeenCalled();
});
