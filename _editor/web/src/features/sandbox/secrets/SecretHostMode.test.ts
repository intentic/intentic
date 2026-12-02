// The Secrets view's one switch over every secret's host guard: on while each secret's own "Goes to" decides, and
// flipped off by whoever runs secrets, which writes the mode and nothing else; anybody else reads it as a word.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";

const mode = ref<`each` | `off` | undefined>(`each`);
const runsSecrets = ref(true);
const setMode = {
    mutateAsync: jest.fn(async (next: `each` | `off`) => {
        mode.value = next;
        return { mode: next };
    }),
    isPending: ref(false),
};

jest.mock(`../../../models/capabilities/useSecrets`, () => ({
    useSecretHostMode: () => ({ mode, setMode }),
    useCredentialGates: () => ({ runsSecrets }),
}));

const { default: SecretHostMode } = await import("./SecretHostMode.vue");

const mount = () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(SecretHostMode) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    const toggle = (): HTMLInputElement | null => el.querySelector<HTMLInputElement>(`input[role="switch"], input[type="checkbox"]`);
    const done = (): void => {
        app.unmount();
        el.remove();
    };
    return { el, toggle, done };
};

beforeEach(() => {
    mode.value = `each`;
    runsSecrets.value = true;
    setMode.mutateAsync.mockClear();
});

it("reads on while each secret decides, and turns every guard off when flipped", async () => {
    const { el, toggle, done } = mount();
    expect(el.textContent).toContain(`Ask before a secret goes somewhere new`);
    expect(el.textContent).toContain(`Each secret's own Goes to decides`);
    expect(toggle()?.checked).toBe(true);
    toggle()?.click();
    await Promise.resolve();
    await nextTick();
    expect(setMode.mutateAsync).toHaveBeenCalledWith(`off`);
    expect(el.textContent).toContain(`not the ones here now, and not any added later`);
    done();
});

it("shows somebody who does not run secrets the setting as a word, with nothing to flip", () => {
    runsSecrets.value = false;
    mode.value = `off`;
    const { el, toggle, done } = mount();
    expect(toggle()).toBeNull();
    expect(el.textContent).toContain(`Off`);
    done();
});

it("draws nothing until the sandbox has said which it is", () => {
    mode.value = undefined;
    const { el, done } = mount();
    expect(el.textContent?.trim()).toBe(``);
    done();
});
