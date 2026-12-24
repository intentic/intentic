import type { SandboxSummary } from "@intentic/api-contract";
import type { PresentationRead } from "@intentic/sandbox-contract/schemas/system";
import { nextTick, ref } from "vue";
import { directMode } from "../../../client/directory/directState";
import { inSetup } from "../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { startOwnLogo } from "./ownLogo";

// A sandbox connected by its address was a bare letter on the rail, since its logo is set on another platform. These pin
// that its row takes the logo the sandbox itself keeps, once, and that no other row is ever written.

const LOGO = `data:image/webp;base64,AAAA`;
const pointer = (over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id: `a`, name: `intentic`, daemonUrl: `https://sandbox-aaaaaaaaaaaa.elsewhere.test`, ...over });

let stop: () => void = () => undefined;
afterEach(() => {
    stop();
    directMode.value = false;
});

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const started = async (open: SandboxSummary, world: { readonly image?: string | null; readonly up?: boolean; readonly serves?: boolean } = {}) => {
    const active = ref<SandboxSummary | undefined>(open);
    const reachable = ref(world.up ?? true);
    const read = jest.fn(
        async (_input: unknown, _options: unknown): Promise<PresentationRead> => ({
            presentation: { name: `intentic`, image: world.image === undefined ? LOGO : world.image, at: `2026-12-24T10:00:00.000Z` },
        }),
    );
    // The platform's answer lands on the list, as useSandbox's does.
    const update = jest.fn(async (id: string, input: { image: string }) => {
        if (active.value?.id === id) {
            active.value = { ...active.value, ...input };
        }
    });
    const setUp = inSetup(() =>
        startOwnLogo({ active, reachable, rpc: fakeSandboxRpc({ system: { presentation: read } }), supports: () => world.serves ?? true, update }),
    );
    stop = setUp.stop;
    await settled();
    return { active, reachable, read, update };
};

test(`a sandbox connected by its address takes its own logo, once it answers and only once`, async () => {
    const { active, reachable, read, update } = await started(pointer(), { up: false });
    expect(read).not.toHaveBeenCalled();

    reachable.value = true;
    await nextTick();
    await settled();
    expect(read.mock.calls).toEqual([[undefined, { context: { at: `a` } }]]);
    expect(update.mock.calls).toEqual([[`a`, { image: LOGO }]]);

    reachable.value = false;
    await nextTick();
    reachable.value = true;
    await nextTick();
    await settled();
    expect(active.value?.image).toBe(LOGO);
    expect(read).toHaveBeenCalledTimes(1);
});

test(`one whose directory listing pinned it takes it too, whatever version it reported`, async () => {
    const { update } = await started(pointer({ daemonVersion: `1.470.0`, identityPinned: true }));
    expect(update).toHaveBeenCalledTimes(1);
});

test(`a row with a logo, one this platform set up, and one shared with the reader are never asked about`, async () => {
    for (const row of [pointer({ image: `data:image/png;base64,BBBB` }), pointer({ daemonVersion: `1.470.0` }), pointer({ tier: `collaborator` })]) {
        const { read, update } = await started(row);
        stop();
        expect([read.mock.calls.length, update.mock.calls.length]).toEqual([0, 0]);
    }
});

test(`nothing is written for a sandbox with no logo, one too old to say, or a window open without the platform`, async () => {
    expect((await started(pointer(), { image: null })).update).not.toHaveBeenCalled();
    stop();
    expect((await started(pointer(), { serves: false })).read).not.toHaveBeenCalled();
    stop();
    directMode.value = true;
    expect((await started(pointer())).read).not.toHaveBeenCalled();
});

test(`a logo picked here while the sandbox was answering is kept`, async () => {
    const active = ref<SandboxSummary | undefined>(pointer());
    const update = jest.fn(async () => undefined);
    let answer: (read: PresentationRead) => void = () => undefined;
    const presentation = () => new Promise<PresentationRead>((resolve) => (answer = resolve));
    stop = inSetup(() => startOwnLogo({ active, reachable: ref(true), rpc: fakeSandboxRpc({ system: { presentation } }), supports: () => true, update })).stop;

    active.value = pointer({ image: `data:image/png;base64,BBBB` });
    await nextTick();
    answer({ presentation: { name: `intentic`, image: LOGO, at: `2026-12-24T10:00:00.000Z` } });
    await settled();
    expect(update).not.toHaveBeenCalled();
});
