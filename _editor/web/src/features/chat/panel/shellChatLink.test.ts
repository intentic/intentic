import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { createMemoryHistory, createRouter } from "vue-router";
import { inSetup } from "../../../testing/inSetup";
import { useShellChatLink } from "./shellChatLink";

const opening = async (path: string) => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:all(.*)*`, component: { render: () => null } }] });
    await router.push(path);
    const open = jest.fn();
    const { stop } = inSetup(() => useShellChatLink(open), { plugins: [(app) => app.use(router)] });
    /** Once the address settled there: the drafts opened so far. */
    const at = async (address: string): Promise<number> => {
        await waitFor(() => expect(router.currentRoute.value.fullPath).toBe(address));
        return open.mock.calls.length;
    };
    return { router, at, stop };
};

it(`opens one draft per press of the shell's link, on a cold start or an open chat, keeping the sandbox it names`, async () => {
    const { router, at, stop } = await opening(`/chat?sandbox=box-a&shellChat=first`);
    expect(await at(`/chat?sandbox=box-a`)).toBe(1);
    await router.push(`/chat?sandbox=box-b&shellChat=second`);
    expect(await at(`/chat?sandbox=box-b`)).toBe(2);
    stop();
});

it.each([`/chat`, `/chat?shellChat=`, `/chat?shellChat=a&shellChat=b`])(`opens none for %s`, async (path) => {
    const { at, stop } = await opening(path);
    expect(await at(path)).toBe(0);
    stop();
});
