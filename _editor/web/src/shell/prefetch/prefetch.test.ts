// Background half of 'navigation never waits': walks every view registered through asyncView and pulls its chunk via
// the same loader, once per window no matter how often the shell remounts. A failing chunk does not stop the rest.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { h } from "vue";
import { asyncView } from "../../components/asyncView";
import { prefetchViewsAtIdle } from "./prefetch";

it(`pulls every registered view once, at idle, and survives a loader that fails`, async () => {
    jest.useFakeTimers();
    const last = jest.fn(() => Promise.resolve({ default: { render: () => h(`div`) } }));
    const nested = jest.fn(() => Promise.resolve({ default: { render: () => h(`div`) } }));
    const first = jest.fn(() => {
        // A view registering a nested asyncView as it evaluates (WorkspaceDesktop inside Workspace) is picked up too.
        asyncView(nested);
        return Promise.resolve({ default: { render: () => h(`div`) } });
    });
    const failing = jest.fn(() => Promise.reject(new Error(`offline`)));
    asyncView(first);
    asyncView(failing);
    asyncView(last);
    // A chunk that is not a view (the add's dialog run) follows the views.
    const extra = jest.fn(() => Promise.resolve());

    prefetchViewsAtIdle([{ load: extra }]);
    // Nothing before idle: the walk must not compete with whatever the mounting view is fetching.
    expect(first).not.toHaveBeenCalled();

    // jsdom has no requestIdleCallback, so the setTimeout fallback is the scheduled path. One view per idle moment: the
    // first idle moment pulls the first view only, and the rest follow one yield apart.
    await advanceTimersByTimeAsync(1_500);
    expect(first).toHaveBeenCalledTimes(1);
    expect(failing).not.toHaveBeenCalled();
    await advanceTimersByTimeAsync(600);
    expect(first).toHaveBeenCalledTimes(1);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(last).toHaveBeenCalledTimes(1);
    expect(nested).toHaveBeenCalledTimes(1);
    expect(extra).toHaveBeenCalledTimes(1);

    // A shell remount calls again; the walk is once per window and the loaders stay fetched-once.
    prefetchViewsAtIdle();
    await advanceTimersByTimeAsync(2_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(last).toHaveBeenCalledTimes(1);
    expect(extra).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
});
