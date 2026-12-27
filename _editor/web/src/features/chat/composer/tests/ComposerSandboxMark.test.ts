import "@intentic/testing/dom";
import { computed, createApp, h, ref } from "vue";

const shop = { id: `box-1`, name: `shop`, image: null };
const lab = { id: `box-2`, name: `lab`, image: null };
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ sandboxes: ref([shop, lab]), active: computed(() => shop) }),
}));
const { default: ComposerSandboxMark } = await import("../ComposerSandboxMark.vue");

const named = (box: string | undefined): string | null | undefined => {
    const el = document.createElement(`div`);
    const app = createApp({ render: () => h(ComposerSandboxMark, { box }) });
    app.mount(el);
    const name = el.querySelector(`[data-composer-sandbox]`)?.getAttribute(`data-composer-sandbox`);
    app.unmount();
    return name;
};

// A chat kept past a switch still sends to the sandbox it lives in, so the open one's logo over it would be the very mistake.
it(`wears the sandbox the chat sends to, not the one the window is on`, () => {
    expect({ here: named(undefined), elsewhere: named(`box-2`), unknown: named(`gone`) }).toEqual({ here: `shop`, elsewhere: `lab`, unknown: undefined });
});
