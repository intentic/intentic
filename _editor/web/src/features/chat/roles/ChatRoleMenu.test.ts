import "@intentic/testing/dom";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { computed, ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import { page, toInside } from "../../../lib/routes/links";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { mounting } from "../../../testing/mounting";
import { RouterLinkStub } from "../../../testing/routerLinkStub";

const roles = ref<Role[]>([]);
const tier = ref<`maintainer` | `member` | `guest`>(`maintainer`);
jest.doMock(`../../../client/sandbox/useTier`, () => ({
    useTier: () => ({ isGuest: computed(() => tier.value === `guest`), canShip: computed(() => tier.value === `maintainer`) }),
}));
jest.doMock(`../../../models/sandbox/access/useAccessProfiles`, () => ({ useAccessProfiles: () => ({ profiles: ref([]) }) }));
jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles, isConnected: (id: string) => id === `x-company` }) }));
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub }));
const { default: ChatRoleMenu } = await import("./ChatRoleMenu.vue");

// Who a chat speaks as: the roles the reader holds, and the built-ins and the way to manage them only for those who may.
const mount = mounting();
const menu = (picked?: string) => {
    const onPicked = jest.fn();
    const element = mount(ChatRoleMenu, { picked, onPicked });
    const row = (words: string): HTMLElement | undefined => [...element.querySelectorAll<HTMLElement>(`button, a`)].find((held) => held.textContent?.includes(words));
    return { element, row, onPicked, manages: element.querySelector(`a`)?.getAttribute(`href`) ?? undefined };
};

beforeEach(() => {
    // The sandbox a link is made in while no route names one.
    activeSandboxId.value = `sb-1`;
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] }];
});

const ROLES_PAGE = toInside(`sb-1`, page.sandboxSettings(`roles`));

// All accounts would reach every account, which is what a guest is not handed.
it.each([
    [`maintainer`, true, ROLES_PAGE],
    [`member`, true, undefined],
    [`guest`, false, undefined],
] as const)(`offers a %s its roles, the built-ins: %p, and the roles page at %p`, (who, builtIns, href) => {
    tier.value = who;
    const { row, manages, onPicked } = menu(`work`);
    expect([row(`All accounts`) !== undefined, row(`No accounts`) !== undefined, manages]).toEqual([builtIns, builtIns, href]);
    row(`Work`)!.click();
    expect(onPicked).toHaveBeenLastCalledWith(`work`);
    // All accounts is what no pick means, so picking it sends none.
    row(`All accounts`)?.click();
    expect(onPicked).toHaveBeenLastCalledWith(builtIns ? undefined : `work`);
    roles.value = [];
    expect(menu().manages).toBe(href);
});

it(`marks a role only while every account it holds is signed out`, () => {
    roles.value = [...roles.value, { id: `home`, capabilities: [`reddit-home`] }];
    const { row } = menu();
    expect([row(`reddit-work · x-company`), row(`reddit-home`)].map((held) => held?.textContent?.includes(`not signed in yet`))).toEqual([false, true]);
});
