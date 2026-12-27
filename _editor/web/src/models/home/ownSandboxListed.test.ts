import "@intentic/testing/dom";
import { nextTick, ref } from "vue";
import { inSetup } from "../../testing/inSetup";
import { sandboxSummary } from "../../testing/sandboxSummary";

// The app makes this PC's own sandbox, so the page reads the account's list again once it is there.

const SEEN = `2026-12-27T08:00:00Z`;
const sandboxes = ref([sandboxSummary({ id: `marta`, lastSeenAt: SEEN })]);
const listAnswered = ref(true);
const refresh = jest.fn(async () => []);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, listAnswered, refresh }) }));
const { startOwnSandboxListing } = await import("./ownSandboxListed");

const say = async (own: object | null): Promise<void> => {
    Object.assign(window, { __INTENTIC_OWN_SANDBOX__: own });
    window.dispatchEvent(new Event(`intentic-own-sandbox`));
    await nextTick();
};

it(`reads the list again when it is made, and not while it is being made or once it is listed`, async () => {
    await say({ id: `own1`, name: `Office PC`, making: { share: 0.2 } });
    const { stop } = inSetup(startOwnSandboxListing);
    await say({ id: `own1`, name: `Office PC`, making: { share: 0.9 } });
    expect(refresh).not.toHaveBeenCalled();
    await say({ id: `own1`, name: `Office PC` });
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
    sandboxes.value = [...sandboxes.value, sandboxSummary({ id: `own1`, lastSeenAt: SEEN })];
    inSetup(startOwnSandboxListing).stop();
    expect(refresh).toHaveBeenCalledTimes(1);
    await say(null);
});
