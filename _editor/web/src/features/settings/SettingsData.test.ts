import { appSaves } from "../../testing/appSaves";
import { ref } from "vue";
import { mounting } from "../../testing/mounting";

// allow(editor-module-mock): the export is one read of the platform; only the platform and the account stand in.
jest.doMock("../../lib/useApi", () => ({ apiClient: { me: { export: async () => ({ user: { name: `Ada` } }) } } }));
jest.doMock("../../client/auth/useAccount", () => ({ useAccount: () => ({ local: ref(false) }) }));
jest.doMock("../../client/auth/deviceAccounts", () => ({ useDeviceAccounts: () => ({ deleteAndContinue: async () => `signed-out` }) }));
jest.doMock("../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ sandboxes: ref([]), activeSandboxId: ref(`s1`) }) }));
const { default: SettingsData } = await import("./SettingsData.vue");
const { forgetOperations } = await import("../../workbench/operations/operations");

const mount = mounting();
afterEach(() => forgetOperations());

it(`saves the account's export under its name, in the Android app too`, async () => {
    const page = mount(SettingsData);
    const saved = await appSaves(async () => {
        [...page.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Export`)?.click();
        await new Promise((resolve) => setTimeout(resolve));
    });
    expect(saved).toEqual([`intentic-data-export.json`]);
});
