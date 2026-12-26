import { computed, effectScope, nextTick, shallowRef } from "vue";
import type { LocalBrowserAct, LocalBrowserTab } from "../../../app/environments/localHost";
import { useShares } from "./useShares";

const tab = (id: number, share?: number): LocalBrowserTab => ({
    id,
    url: `https://${id}.test/`,
    loading: false,
    back: false,
    forward: false,
    split: 1,
    ...(share === undefined ? {} : { share }),
});

it(`draws what a hand asks for at once, and asks the app for the newest alone once it is done with the last`, async () => {
    const tabs = shallowRef<readonly LocalBrowserTab[]>([tab(1), tab(2)]);
    const asked: LocalBrowserAct[] = [];
    let answer = (): void => {};
    const scope = effectScope();
    const act = (one: LocalBrowserAct): Promise<void> => {
        asked.push(one);
        return new Promise((resolve) => (answer = resolve));
    };
    const { shares, share } =
        scope.run(() =>
            useShares(
                computed(() => tabs.value),
                act,
            ),
        ) ?? {};
    share?.([1.1, 0.9]);
    share?.([1.2, 0.8]);
    share?.([1.3, 0.7]);
    expect(shares?.value).toEqual([1.3, 0.7]);
    answer();
    await nextTick();
    await nextTick();
    expect(asked).toEqual([
        {
            do: `share`,
            shares: [
                [1, 1.1],
                [2, 0.9],
            ],
        },
        {
            do: `share`,
            shares: [
                [1, 1.3],
                [2, 0.7],
            ],
        },
    ]);
    // The app has the last of them, and then another stands beside them, which has them all equal again.
    tabs.value = [tab(1, 1.3), tab(2, 0.7)];
    answer();
    await nextTick();
    expect(shares?.value).toEqual([1.3, 0.7]);
    tabs.value = [tab(1), tab(2), tab(3)];
    expect(shares?.value).toEqual([1, 1, 1]);
    scope.stop();
});
