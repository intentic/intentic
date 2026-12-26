import "@intentic/testing/dom";
import { computed, ref } from "vue";
import type { ExtensionEntry } from "../../../extensions/useExtensionList";
import { mounting } from "../../../../testing/mounting";

// Asking an agent to tighten what a workspace extension may reach starts a turn, which the daemon refuses a viewer.

const drives = ref(true);
jest.doMock(`../../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canDrive: computed(() => drives.value) }) }));
jest.doMock(`../../../../models/fleet/agentActions`, () => ({ startAgent: jest.fn() }));

const { default: ExtensionReach } = await import("./ExtensionReach.vue");
const draw = mounting();

const entry = {
    extension: {
        source: `workspace`,
        usage: { "GET /agents": { calls: 4 } },
        manifest: { publisher: `intentic`, name: `digest`, permissions: { sandbox: [`GET /agents`, `GET /system/usage`] } },
    },
    // SAFETY: the card reads only the extension's source, its routes and their calls.
} as unknown as ExtensionEntry;

const ASK = `Have an agent go through them`;

it(`offers the agent to whoever may start one, and a viewer the routes alone`, () => {
    drives.value = true;
    expect(draw(ExtensionReach, { entry }).textContent).toContain(ASK);
    drives.value = false;
    const read = draw(ExtensionReach, { entry });
    expect(read.textContent).toContain(`/system/usage`);
    expect(read.textContent).not.toContain(ASK);
});
