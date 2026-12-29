import { computed, ref } from "vue";
import type { LocalBrowserAct, LocalBrowserTab } from "../../../app/environments/localHost";
import type { OpenThing } from "./openThings";
import { useOpening } from "./useOpening";

const PAGE: LocalBrowserTab = { id: 3, url: `https://news.test/`, title: `News`, loading: false, back: false, forward: false };
const OPEN: OpenThing = { id: `t`, face: { label: `Docs`, icon: `globe` }, opens: { kind: `tab`, id: 8 } };

it.each<[string, Partial<LocalBrowserTab>, LocalBrowserAct[]]>([
    [`a page as it is`, {}, [{ do: `select`, id: 8 }]],
    [
        `no new tab behind, which was only the way there`,
        { url: `` },
        [
            { do: `select`, id: 8 },
            { do: `close`, id: 3 },
        ],
    ],
    [`a new tab that stands beside another`, { url: ``, split: 1 }, [{ do: `select`, id: 8 }]],
])(`leaves %s for a tab that is open already`, async (_what, front, asked) => {
    const acts: LocalBrowserAct[] = [];
    const opening = useOpening({
        act: async (act) => void acts.push(act),
        front: computed(() => ({ ...PAGE, ...front })),
        carried: ref(),
        landing: () => undefined,
    });
    await opening.open(OPEN, undefined);
    expect(acts).toEqual(asked);
});
