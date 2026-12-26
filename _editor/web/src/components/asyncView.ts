import { AWAIT_SCOPE } from "@intentic/extension-api";
import { Await, Notice } from "@intentic/ui";
import { type Component, computed, defineComponent, h, inject, nextTick, onMounted, watch } from "vue";
import { useRouter } from "vue-router";
import { t } from "@intentic/ui/i18n";
import { finishBoot } from "../app/perf/boot";
import { pageWaits } from "../app/perf/pageOpen";
import { pageImprint } from "../lib/routes/pageImprint";
import { heldFromDrawn } from "../lib/windows/nativeDrawn";
import ChunkLoadNotice from "./chunk/ChunkLoadNotice.vue";
import { useChunkLoaded, viewChunk } from "./chunk/viewChunk";

// Wraps a route's `() => import(...)` so navigation completes immediately, and waits for the chunk as every view waits
// (<Await>, over viewChunk.ts): a dead chunk gets loadChunk's one reload onto the page just landed on, anything else a
// notice with retry. A view with an outline is remembered per path and open part (`route:` and `pageImprint`):
// the next wait for it draws the page as it last looked, the outline only until it has been seen once, and its first
// reads are waited for under that look too. A view without one draws nothing until its code is here, then waits for itself.

type Loader = () => Promise<{ readonly default: Component }>;

// Where a view stands in the phone's idle prefetch (shell/prefetch/prefetch.ts): `first` for where a phone's next tap goes (an
// agent's page from the board, the menu), `skip` for a view a phone never draws, whose chunk would be downloaded and
// evaluated for nothing. Absent is route order, which is all a desktop ever uses.
export type MobilePrefetch = `first` | `skip`;

export interface ViewLoader {
    readonly load: () => Promise<unknown>;
    readonly mobile?: MobilePrefetch;
}

// Every registered loader, walked by the idle prefetcher; shared, so a prefetched view mounts synchronously.
const registered: ViewLoader[] = [];
export const viewLoaders: readonly ViewLoader[] = registered;

// Each wrapper's own loader, by the component it returned, so a navigation can ask for the chunk of the view it is about
// to show while its guards still run (router/index.ts). The same shared fetch, so the mount that follows finds it done.
const loaderOf = new WeakMap<Component, () => Promise<void>>();
const landedOf = new WeakMap<Component, () => boolean>();

/** An asyncView's own chunk, fetched once for every caller; undefined for any other component. */
export const viewLoader = (component: Component): (() => Promise<void>) | undefined => loaderOf.get(component);

/** Whether a component would draw now, without a wait for its code; one that is no asyncView always has it. */
export const viewLanded = (component: Component): boolean => landedOf.get(component)?.() ?? true;

/** Starts fetching an asyncView's chunk ahead of its mount; anything else is ignored. A failure is left to the mount. */
export const warmView = (component: Component): void => {
    // a warm that fails is retried by the mount, which owns the failure path (loadChunk, notice).
    viewLoader(component)?.().catch(() => undefined);
};

export const asyncView = (load: Loader, outline?: Component, options: { readonly mobile?: MobilePrefetch } = {}): Component => {
    // One fetch shared by the prefetcher and every mount; survives unmounts, so a revisit renders synchronously.
    const chunk = viewChunk(async () => (await load()).default);
    registered.push(options.mobile === undefined ? { load: chunk.fetch } : { load: chunk.fetch, mobile: options.mobile });

    const wrapper = defineComponent({
        name: `AsyncView`,
        // What the route hands its view (`props: true`, a route's props function) is the view's, not this wrapper's: it
        // goes through to the view rather than onto the wait's element. Until 2026-11-11 it was dropped, and a local
        // window's process page (`process/:id`) never learnt which process it was, so every one read "This has ended."
        inheritAttrs: false,
        setup(_, { attrs }) {
            const router = useRouter();
            const { loaded: view, offline } = useChunkLoaded(() => chunk);
            // A view inside another (WorkspaceDesktop in Workspace) is part of that page's wait, which the outer one says.
            const onWaits = inject(AWAIT_SCOPE, undefined) === undefined ? pageWaits : undefined;
            // The page load ends where its first view has drawn (app/perf/boot.ts; a no-op after the first).
            const drawn = (): void => finishBoot(String(router.currentRoute.value.name ?? router.currentRoute.value.path));
            onMounted(() => {
                if (chunk.landed() !== undefined) {
                    drawn();
                }
            });
            watch(
                () => chunk.landed(),
                (shown) => {
                    if (shown !== undefined) {
                        void nextTick(drawn);
                    }
                },
            );
            // Without an outline there is nothing to see until the code is here: the Android app's cover stands till then.
            heldFromDrawn(() => outline === undefined && chunk.landed() === undefined && view.value.state !== `failed`);
            // Per path, not per route: one hub's sections are different pages, and so are one page's parts (pageImprint).
            const imprint = computed(() => (outline === undefined ? undefined : `route:${pageImprint(router.currentRoute.value)}`));

            return () =>
                h(
                    Await,
                    { of: view.value, imprint: imprint.value, page: true, onWaits },
                    {
                        default: ({ data }: { readonly data: Component }) => h(data, attrs),
                        // Without an outline the wait is only marked busy: a page drawn before its code would be a guess.
                        fallback: () => (outline === undefined ? h(`div`, { class: `contents`, "aria-busy": `true` }) : h(outline)),
                        failed: ({ error, retry }: { readonly error: string; readonly retry: (() => void) | undefined }) =>
                            h(`div`, { class: `ui-page` }, [
                                offline.value
                                    ? h(ChunkLoadNotice, { retry })
                                    : h(Notice, {
                                          of: {
                                              tone: `danger`,
                                              title: t(`common.asyncView.viewCouldntLoad`),
                                              detail: error,
                                              action: retry === undefined ? undefined : { label: t(`ui.action.tryAgain`), run: retry },
                                          },
                                      }),
                            ]),
                    },
                );
        },
    });
    loaderOf.set(wrapper, chunk.fetch);
    landedOf.set(wrapper, () => chunk.landed() !== undefined);
    return wrapper;
};
