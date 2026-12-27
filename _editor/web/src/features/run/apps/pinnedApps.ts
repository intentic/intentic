import { type AppMark, type AppsState, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { usePoll } from "@intentic/ui/async";
import { brandPicture, brandUrl, loadBrand } from "@intentic/ui/brand-mark";
import { useQueries } from "@tanstack/vue-query";
import { computed, type Ref, watch } from "vue";
import type { DesktopSandboxApp } from "../../../app/environments/presence/desktopApps";
import { useOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { rememberedLogoOf } from "../../../client/directory/logoThumbnail";
import { seenOnThisComputer } from "../../../client/endpoint/onThisComputer";
import { sandboxScopeOf } from "../../../client/sandbox/scope/sandboxScopeOf";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { pinnedSandboxes } from "../../../models/home/pinnedSandboxes";
import { MARK_SHARE, markInk } from "./markInk";
import { opensFor } from "./nativeApps";

// THE APPS OF THE PERSON'S PINNED SANDBOXES, and of the one this PC came with, read for a page that can ask no sandbox
// itself: a new tab of Intentic Browser's, which the desktop app draws (app/environments/presence/desktopApps.ts). What is
// installed in the sandbox itself, never on a computer beside it: those are that computer's to open.

const APPS = `nativeApps.state`;

// A picture past this is left out for the letter: each app's rides in one link to the app.
const PICTURE_CHARS = 32_768;

const pictureOf = async (mark: AppMark): Promise<string | undefined> => {
    if (mark.image !== undefined) {
        return (await rememberedLogoOf(mark.image)) ?? undefined;
    }
    const url = brandUrl(mark.slug);
    const brand = url === undefined ? undefined : await loadBrand(url);
    return brand === undefined ? undefined : brandPicture(brand, mark.color, markInk(mark), MARK_SHARE);
};

/** `mark` as a page draws it that can fetch nothing: a glyph is a picture of itself. */
export const drawnMark = async (mark: AppMark): Promise<DesktopSandboxApp[`mark`]> => {
    const image = await pictureOf(mark);
    return {
        color: mark.color,
        ...(image === undefined || image.length > PICTURE_CHARS ? {} : { image }),
        ...(mark.dark === true ? { dark: true } : {}),
    };
};

/** What a new tab offers of `state`, `here` saying whether the reader is at the computer the sandbox runs on. */
export const offeredApps = (state: AppsState, here: boolean): Promise<DesktopSandboxApp[]> =>
    Promise.all(
        state.installed
            .filter((app) => app.place === SANDBOX_PLACE)
            .map(async (app) => ({
                key: app.key,
                name: app.name,
                mark: await drawnMark(app.mark),
                running: app.running,
                // Its own pick is the screen of the computer it runs on, which nobody is sitting at.
                ...(app.opens !== opensFor(app, here) ? { where: `desktop` as const } : {}),
            })),
    );

/** Tells `tell` what each pinned sandbox has, and this PC's own once it is made, as it changes, while `shown`: read every
 *  `everyMs`, and the one this window is on as its daemon says so. One that does not answer, asleep say, has what it last
 *  had. */
export const followPinnedApps = (
    { shown, everyMs }: { readonly shown: Readonly<Ref<boolean>>; readonly everyMs: number },
    tell: (sandbox: string, apps: readonly DesktopSandboxApp[]) => void,
): void => {
    const { sandboxes } = useSandbox();
    const own = useOwnSandbox();
    const wanted = computed(() => {
        const mine = own.value?.making === undefined ? own.value?.id : undefined;
        return mine === undefined || pinnedSandboxes.value.includes(mine) ? pinnedSandboxes.value : [...pinnedSandboxes.value, mine];
    });
    const ids = computed(() => wanted.value.filter((id) => sandboxes.value.some((box) => box.id === id)));
    const query = (id: string) => ({ ...sandboxScopeOf(id).query(APPS, undefined, { unpersisted: true }), staleTime: everyMs - 1 });
    const read = (): void => {
        for (const id of ids.value.filter((listed) => sandboxScopeOf(listed).supportsRoute(APPS))) {
            const { queryKey, ...options } = query(id);
            void queryClient.prefetchQuery({ ...options, queryKey: queryKey.value });
        }
    };
    // allow(product-polling): other sandboxes have no event stream to this window, and only while a new tab may draw them
    const poll = usePoll({ everyMs, check: read, visible: shown });
    poll.start();
    // One just pinned, or listed at last, is not waited for.
    watch(
        () => ids.value.join(`,`),
        () => (shown.value ? read() : undefined),
    );
    const reads = useQueries({ shallow: true, queries: computed(() => ids.value.map((id) => ({ ...query(id), enabled: false }))) }, queryClient);
    const readings = computed(() =>
        ids.value.flatMap((id, at) => {
            const state = reads.value[at]?.data;
            return state === undefined ? [] : [{ id, state, here: seenOnThisComputer(id) }];
        }),
    );
    // A mark is drawn after it is read, so an answer that comes later than a newer one is left.
    let turn = 0;
    watch(
        readings,
        async (now) => {
            turn += 1;
            const mine = turn;
            const offered = await Promise.all(now.map(async ({ id, state, here }) => ({ id, apps: await offeredApps(state, here) })));
            if (mine === turn) {
                offered.forEach(({ id, apps }) => tell(id, apps));
            }
        },
        { immediate: true },
    );
};
