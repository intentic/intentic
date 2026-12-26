import "@intentic/testing/dom";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { computed, defineComponent, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { mounting } from "../testing/mounting";

// Where a guest lands from an address it may not stand on. A link to the sandbox's settings, or to a page an extension
// adds there, opened the guest's own conversation without a word; it opens the one section a guest has there instead.

const BOX = `a1b2c3d4e5f6`;
jest.doMock(`../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest: computed(() => true), homeOnly: computed(() => false) }) }));
jest.doMock(`../client/sandbox/useMembers`, () => ({ selfAgents: () => ref(`run`) }));
jest.doMock(`../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: ref(BOX) }) }));

const { useGuestFence } = await import("./guestFence");
const draw = mounting();
const inside = (link: Parameters<typeof insidePath>[1]): string => insidePath(BOX, link);

const landsFrom = async (path: string): Promise<string> => {
    const blank = defineComponent({ render: () => null });
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/:rest(.*)*`, component: blank, meta: { frame: `inside` } }],
    });
    await router.push(path);
    const shell = defineComponent({
        setup: () => {
            useGuestFence();
            return () => null;
        },
    });
    draw(shell, {}, { plugins: [(app) => app.use(router)] });
    await nextTick();
    await router.isReady();
    await new Promise((settled) => setTimeout(settled, 0));
    return router.currentRoute.value.path;
};

it.each([
    [inside(page.sandboxSettings()), inside(page.sandboxSettings(`access`))],
    [inside(page.sandboxSettings(`ports`)), inside(page.sandboxSettings(`access`))],
    [inside(page.sandboxSettings(`access`)), inside(page.sandboxSettings(`access`))],
    [inside(page.capabilities()), inside(page.chat())],
])(`takes a guest from %s to %s`, async (from, to) => {
    expect(await landsFrom(from)).toBe(to);
});
