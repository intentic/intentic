import { nextTick, ref } from "vue";

const kept = new Map<string, string>();
Object.assign(globalThis, {
    window: globalThis,
    localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
    },
    __INTENTIC_OWN_SANDBOX__: { id: `own`, name: `ThinkPad` },
});
const activeSandboxId = ref<string | undefined>(`shop`);
jest.doMock("../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ activeSandboxId }) }));
const { chatTucked, setChatTucked } = await import("./chatPanelLayout");

it(`stands folded in the sandbox this PC came with, until its person opens it`, async () => {
    expect(chatTucked.value).toBe(false);
    activeSandboxId.value = `own`;
    expect(chatTucked.value).toBe(true);
    setChatTucked(false);
    await nextTick();
    expect(chatTucked.value).toBe(false);
});
