import "@intentic/testing/dom";
import { CAPABILITY_CATALOG } from "@intentic/capability-catalog";
import { resetSandboxScope } from "@intentic/extension-api";
import { stashedMarker } from "@intentic/sandbox-contract/schemas/capabilities";
import type { McpSignInWait } from "@intentic/sandbox-contract/schemas/mcp-sign-in";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { createApp, h, reactive, ref, shallowRef } from "vue";
import type { FormValues } from "../../../models/capabilities/form";
import { mcpField, signInForm } from "../../../models/capabilities/signIn/fieldSignIn";
import { inSetup } from "../../../testing/inSetup";
import FieldStandIn from "../connect/FieldStandIn.vue";
import { useFieldStandIns } from "./fieldStandIns";

const tile = CAPABILITY_CATALOG.find((entry) => entry.id === `custom`)!;
const field = tile.fields.find((item) => item.key === `token`)!;
const url = `https://mcp.example.com`;
afterEach(() => resetSandboxScope());

test(`a need reopened after a refused save reattaches to the signed-in row and can spend only its own grant`, async () => {
    const land = jest.fn(async (_patch: FormValues) => false);
    const signIn = { need: `original`, prepare: () => land };
    const form = signInForm(tile.id, undefined, signIn.need);
    const answer = Promise.withResolvers<McpSignInWait>();
    const press = inSetup(() =>
        mcpField.use(
            { form, field: field.key, signIn },
            { url },
            () => undefined,
            {
                start: async () => ({ flow: `f`, authorizeUrl: `https://a/authorize`, redirectUri: `https://sbx/cb`, server: `Example` }),
                wait: () => answer.promise,
            },
            () => ({ location: { href: `` }, close: () => undefined }),
        ),
    );
    const running = press.result.begin({ url });
    press.stop();
    answer.resolve({ state: `done`, token: `mine`, server: `Example`, account: `reader@example.com` });
    await running;
    expect(land).toHaveBeenCalledWith({ token: stashedMarker(`mine`) });

    const card = (need: string) => {
        const values = reactive<FormValues>({});
        const selected = shallowRef<typeof tile | undefined>(tile);
        const setup = inSetup(() =>
            useFieldStandIns({
                selected,
                values,
                editing: ref(undefined),
                kept: shallowRef(new Set<string>()),
                alarm: () => undefined,
                signIn: { ...signIn, need },
            }),
        );
        return { setup, selected, values };
    };
    const other = card(`different`);
    expect(other.values).toEqual({});
    other.setup.stop();
    const { setup, selected, values } = card(signIn.need);
    expect(values).toEqual({ url });
    const row = setup.result.of(field)!;
    expect(row.kind).toBe(`mcpSignIn`);
    const host = document.createElement(`div`);
    const app = createApp({ render: () => h(FieldStandIn, row) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.mount(host);
    expect(host.textContent).toContain(`reader@example.com`);
    expect(values[`token`]).toBe(stashedMarker(`mine`));
    expect(land).toHaveBeenCalledTimes(1);
    app.unmount();
    selected.value = undefined;
    setup.stop();
    setup.result.forgetSignIns();
    const saved = card(signIn.need);
    expect(saved.values).toEqual({});
    saved.setup.stop();
});
