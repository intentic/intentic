import { watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { selfAgents } from "../client/sandbox/useMembers";
import { useTier } from "../client/sandbox/useTier";
import { useSandbox } from "../client/sandbox/useSandbox";
import { GUEST_SETTINGS, guestFenceOf, inSandboxSettings } from "../lib/routes/guestPaths";
import { here, page, routeSandbox } from "../lib/routes/links";

// Keeps a guest member on the screens the daemon answers it on (guestPaths.ts). The tier arrives after the first paint
// (the summary loads, then corrects a default of owner), so a watch and not a guard: the redirect has to fire when
// the tier lands, not only when the route changes. Which kind of guest it is (its assistants, or its home alone) arrives
// later still, from its own access read, and nothing moves until it has: fenced as the wrong kind first, a home-only
// guest would be sent to a chat it cannot open and then back.
export const useGuestFence = (): void => {
    const route = useRoute();
    const router = useRouter();
    const { isGuest, homeOnly } = useTier();
    const agents = selfAgents();
    const { activeSandboxId } = useSandbox();
    watch(
        [() => route.path, isGuest, homeOnly, agents],
        ([path, guest, home, known]) => {
            if (!guest || known === undefined) {
                return;
            }
            // The chat it is sent to is the sandbox's it stands in.
            const fence = guestFenceOf(home, routeSandbox(route) ?? activeSandboxId.value);
            if (!fence.allowed(path)) {
                void router.replace(inSandboxSettings(path) ? here(page.sandboxSettings(GUEST_SETTINGS), route) : fence.home);
            }
        },
        { immediate: true },
    );
};
