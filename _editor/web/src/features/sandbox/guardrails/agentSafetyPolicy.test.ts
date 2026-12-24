// The safety policy page when its read fails.
import "@intentic/testing/dom";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import * as uiOriginal from "@intentic/ui";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

const answered = ref(true);
const readError = ref<string | undefined>(undefined);
jest.doMock(`../environment/useSafetyPolicy`, () => ({
    useSafetyPolicy: () => ({
        text: computed(() => `Ask before deleting anything.\n`),
        custom: computed(() => true),
        save: jest.fn(),
        isSaving: computed(() => false),
        saveError: computed(() => null),
        answered,
        error: readError,
    }),
}));

// The document surface is `@intentic/ui`'s own and has its own suite; this page only hands it the text.
jest.doMock(`@intentic/ui`, () => ({
    ...uiOriginal,
    MarkdownDocument: defineComponent({
        props: { modelValue: String, editable: Boolean, stored: String },
        setup: (props) => () => h(`div`, { class: `policy-doc`, "data-editable": String(props.editable), "data-stored": props.stored ?? `none` }),
    }),
}));

const { default: AgentSafetyPolicy } = await import("./AgentSafetyPolicy.vue");

afterEach(() => {
    answered.value = true;
    readError.value = undefined;
});

const mount = async (): Promise<HTMLElement> => {
    const host = draw(AgentSafetyPolicy);
    await nextTick();
    return host;
};

// Under a failing read the page drew an empty policy, editable, with Save: one press would have replaced the sandbox's
// real policy with nothing. Only the daemon's answer makes the document editable.
test("a policy read that failed is never offered as an empty document to edit and save", async () => {
    answered.value = false;
    readError.value = `the sandbox did not answer`;
    const host = await mount();
    const doc = host.querySelector(`.policy-doc`);
    expect(doc?.getAttribute(`data-editable`)).toBe(`false`);
    expect(doc?.getAttribute(`data-stored`)).toBe(`none`);
    expect(host.textContent).toContain(`the sandbox did not answer`);
});
