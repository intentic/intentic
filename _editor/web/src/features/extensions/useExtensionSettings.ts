import type { SettingValue } from "@intentic/extension-api";
import { type InjectionKey, type ShallowRef, shallowRef } from "vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";

/* One shared per-extension settings store (keyed by the capability entry id). */

export interface ExtensionSettingsStore {
    // The non-secret values, undefined until the first load resolves. Secret values are NEVER held client-side
    // (the daemon strips them from reads); `secretsSet` names the secret keys that currently hold a value.
    readonly values: ShallowRef<Record<string, SettingValue> | undefined>;
    readonly secretsSet: ShallowRef<readonly string[]>;
    readonly load: () => Promise<void>;
    // Changes one setting and leaves the rest as stored; an empty-string secret clears it. Reloads afterwards so
    // `values` re-strips a secret that rode in, and shows what other windows changed meanwhile.
    readonly save: (key: string, value: SettingValue) => Promise<void>;
}

/** One extension's store over the sandbox's two settings routes, on its own rather than the window's shared one. */
export const openExtensionSettings = (id: string, api: Pick<typeof sandboxRpc.extensions, "settings" | "setSettings"> = sandboxRpc.extensions): ExtensionSettingsStore => {
    const values = shallowRef<Record<string, SettingValue> | undefined>(undefined);
    const secretsSet = shallowRef<readonly string[]>([]);
    const load = async (): Promise<void> => {
        const parsed = await api.settings({ id });
        values.value = parsed.settings;
        secretsSet.value = parsed.secretsSet;
    };
    return {
        values,
        secretsSet,
        load,
        save: async (key, value) => {
            // compat(daemon<1.470.0): it reads no `changed` and drops every key missing here, so the rest goes along.
            await api.setSettings({ id, settings: { ...values.value, [key]: value }, changed: [key] });
            await load();
        },
    };
};

const stores = new Map<string, ExtensionSettingsStore>();

export const extensionSettingsStore = (id: string): ExtensionSettingsStore => {
    const store = stores.get(id) ?? openExtensionSettings(id);
    stores.set(id, store);
    return store;
};

/** Where a settings form gets an extension's store: the shared one, unless a suite provides its own. */
export const EXTENSION_SETTINGS: InjectionKey<(id: string) => ExtensionSettingsStore> = Symbol(`extension-settings`);
