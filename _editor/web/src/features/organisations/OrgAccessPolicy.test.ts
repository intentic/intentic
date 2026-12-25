// An organisation's profiles are named, never given an id: one added in this edit takes its id from its name as it is
// typed, and one the policy already carried keeps the id every bound sandbox points at when it is renamed.
// jsdom: renders the console's own inputs.
import "@intentic/testing/dom";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";
import OrgAccessPolicy from "./OrgAccessPolicy.vue";

const mount = mounting();

it(`derives a new access's id from its name, and keeps an existing one's through a rename`, async () => {
    const profiles = ref<AccessProfile[]>([{ id: `ops`, label: `Ops` }]);
    const Host = defineComponent({
        render: () =>
            h(OrgAccessPolicy, {
                profiles: profiles.value,
                "onUpdate:profiles": (value: AccessProfile[] | undefined) => (profiles.value = value ?? []),
                ceiling: {},
            }),
    });
    const el = mount(Host, {}, { plugins: [(app) => app.use(PrimeVue)] });
    const type = async (at: number, value: string): Promise<void> => {
        const field = el.querySelectorAll<HTMLInputElement>(`details input[maxlength="60"]`)[at]!;
        field.value = value;
        field.dispatchEvent(new Event(`input`));
        await nextTick();
    };
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Add access`))?.click();
    await nextTick();

    await type(0, `Interns`);
    await type(1, `Operations`);
    expect(profiles.value.map(({ id, label }) => ({ id, label }))).toEqual([
        { id: `interns`, label: `Interns` },
        { id: `ops`, label: `Operations` },
    ]);

    // A new name that folds onto an id already in the policy gets the next free one.
    await type(0, `OPS`);
    expect(profiles.value[0]?.id).toBe(`ops-2`);
});
