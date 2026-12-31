import { within } from "@intentic/base/async";
import { lessMotion } from "@intentic/ui/motion";
import { nextTick, onScopeDispose, type Ref, shallowRef } from "vue";
import { type RouteLocationNormalized, useRouter } from "vue-router";
import { viewLoader } from "../../components/asyncView";
import { isPage } from "../../lib/routes/links";
import { useWallpaper } from "../../skins/useWallpaper";
import { onScreen } from "../../workbench/window/onScreen";
import { type Boxes, chatWidth, planMoves, type Way, wayOf } from "./turnMoves";

// ONE PAGE TURNS INTO THE NEXT, WITH WHAT THEY SHARE LEFT STANDING (2026-12-31, the owner: the agents board and the
// assistant share their picture, and still the way between them flickered). The page being left is held until the one
// opened is drawn, then gives way to it, as one view transition (pageTurn.css). What both show is the same pixels in both
// (the rail, the chat, the picture under the board and the assistant), so it does not change at all.
//
// Between a page with the chat beside it and the assistant, which has none, two things move. The chat's column leaves by
// the edge it stands on, or comes in from it. And the box the reader writes in is one box: it travels between the foot of
// the chat and the middle of the assistant's page, its frame changing size around words and presses that keep theirs
// (ChatPane.vue `data-turn-part`). They move by `transform` alone, so the compositor carries them in step with each other
// while the page opened is still being filled in: moved by their width they fell behind the rest, and out of the box.
//
// A sandbox switch is its own arrival (gates/SandboxGate.vue), and so is the rail unrolling (rail/railMorph.ts). A browser
// without view transitions, or a reader who wants less motion, gets the finished page at once.

// Long enough to follow the box across the window, on the house curve, which has it most of the way there by the first third.
const MOVE: KeyframeAnimationOptions = { duration: 340, easing: `cubic-bezier(0.22, 1, 0.36, 1)`, fill: `both` };
// How long the page being left waits for the code of the next: past it, that page says it is loading by itself.
const CODE_WAIT_MS = 200;
// A browser that has not taken its picture of the page by now is not going to: the navigation goes on without it.
const CAPTURE_WAIT_MS = 300;
// A navigation that threw lands nowhere, and the page held for it is let go.
const LANDING_WAIT_MS = 1_000;

const NAME = `view-transition-name`;

const isDrawn = (el: Element): boolean => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left < globalThis.innerWidth && el.closest(`[inert]`) === null;
};

// The box the reader writes in, on the assistant's page or beside another; of several chats side by side, the one in use.
const composerIn = (shell: HTMLElement, onPage: boolean): HTMLElement | undefined => {
    const drawn = [...shell.querySelectorAll<HTMLElement>(`.composer-frame`)].filter(
        (el) => (el.closest(`[data-area="main"]`) !== null) === onPage && isDrawn(el),
    );
    return drawn.find((el) => el.closest(`.chat-pane-on`) !== null) ?? drawn[0];
};

// What moves on one side of the turn, by the name it is captured under.
const movingIn = (shell: HTMLElement, onAssistant: boolean): ReadonlyMap<string, HTMLElement> => {
    const composer = composerIn(shell, onAssistant);
    // What keeps its size in the box to write in while the box changes its own (ChatPane.vue).
    const parts = [...(composer?.querySelectorAll<HTMLElement>(`[data-turn-part]`) ?? [])].map((el) => [el.dataset[`turnPart`], el] as const);
    const chat = onAssistant ? null : shell.querySelector<HTMLElement>(`[data-area="side-panel"]`);
    const found = [[`chat`, chat] as const, [`composer`, composer] as const, ...parts];
    return new Map(found.flatMap(([name, el]) => (el !== null && el !== undefined && isDrawn(el) ? [[`turn-${name}`, el] as const] : [])));
};

// Named for the one capture it is in: a name kept is a stacking context kept.
const nameThem = (moving: ReadonlyMap<string, HTMLElement>): { readonly boxes: Boxes; readonly clear: () => void } => {
    const boxes = new Map([...moving].map(([name, el]) => [name, el.getBoundingClientRect()] as const));
    moving.forEach((el, name) => el.style.setProperty(NAME, name));
    return { boxes, clear: () => moving.forEach((el) => el.style.removeProperty(NAME)) };
};

const codeOf = (to: RouteLocationNormalized): Promise<unknown> =>
    // a chunk that fails is the page's own to say, and to try again (asyncView.ts).
    Promise.all(to.matched.map(({ components }) => components?.[`default`] && viewLoader(components[`default`])?.())).catch(() => undefined);

/**
 * Turns the pages of the shell drawn in `shell`, for as long as it is mounted. `picture` is on through a turn between the
 * board and the assistant: the shell draws the board's own ground on under the chat then, since the board's page ends where
 * the chat begins, and the light on the picture is not the same on both pages: it showed as an edge down the picture.
 */
export const usePageTurn = (shell: Readonly<Ref<HTMLElement | undefined>>): { readonly picture: Readonly<Ref<boolean>> } => {
    const router = useRouter();
    const { wallpaper } = useWallpaper();
    const picture = shallowRef(false);
    const root = document.documentElement;
    let turning: ViewTransition | undefined;
    // A swipe back that the browser drew itself has shown the page already.
    let isDrawnByBrowser = false;
    const onPop = (event: PopStateEvent): void => {
        isDrawnByBrowser = event.hasUAVisualTransition;
    };

    const landing = (to: RouteLocationNormalized): Promise<void> =>
        new Promise((resolve) => {
            const stop = router.afterEach((landed) => {
                if (landed === to) {
                    stop();
                    resolve();
                }
            });
        });

    const turn = (way: Way, to: RouteLocationNormalized, stage: HTMLElement): Promise<true> =>
        new Promise((go) => {
            const landed = landing(to);
            const movingOn = (onAssistant: boolean) => nameThem(way === `page` ? new Map() : movingIn(stage, onAssistant));
            const left = movingOn(way === `from-assistant`);
            let opened = left;
            const late = setTimeout(() => go(true), CAPTURE_WAIT_MS);
            root.dataset[`pageTurn`] = way;
            const mine = document.startViewTransition(async () => {
                clearTimeout(late);
                go(true);
                await within(landed, LANDING_WAIT_MS, undefined);
                await nextTick();
                left.clear();
                opened = movingOn(way === `to-assistant`);
                root.style.setProperty(`--turn-chat`, `${picture.value ? 0 : chatWidth(left.boxes, opened.boxes)}px`);
            });
            turning = mine;
            mine.ready.then(
                () => {
                    for (const { name, frames } of planMoves(left.boxes, opened.boxes)) {
                        root.animate(frames, { ...MOVE, pseudoElement: `::view-transition-group(${name})` });
                    }
                },
                // cut short by the next turn, or a page the browser could not capture: it is on its new page all the same.
                () => undefined,
            );
            void mine.finished
                .catch(() => undefined)
                .then(() => {
                    left.clear();
                    opened.clear();
                    if (turning === mine) {
                        turning = undefined;
                        picture.value = false;
                        delete root.dataset[`pageTurn`];
                        root.style.removeProperty(`--turn-chat`);
                    }
                });
        });

    const stop = router.beforeResolve(async (to, from) => {
        const way = wayOf(to, from);
        const isDrawnAlready = isDrawnByBrowser;
        isDrawnByBrowser = false;
        if (way === undefined || shell.value === undefined) {
            return true;
        }
        await within(codeOf(to), CODE_WAIT_MS, undefined);
        const isPlain = typeof document.startViewTransition !== `function` || lessMotion() || !onScreen.value;
        if (isPlain || isDrawnAlready) {
            return true;
        }
        picture.value = way !== `page` && wallpaper.value !== `none` && (isPage(to, `agents`) || isPage(from, `agents`));
        await nextTick();
        return shell.value === undefined ? true : turn(way, to, shell.value);
    });
    globalThis.addEventListener(`popstate`, onPop, { capture: true });
    onScopeDispose(() => {
        stop();
        globalThis.removeEventListener(`popstate`, onPop, { capture: true });
        turning?.skipTransition();
    });
    return { picture };
};
