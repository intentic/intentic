import type { Parts } from "@intentic/ui/motion";
import { type Ref, shallowRef } from "vue";
import { type RouteLocationNormalized, useRouter } from "vue-router";
import { showsHomeChat } from "../../lib/routes/home";
import { isPage, viewOf } from "../../lib/routes/links";
import { useWallpaper } from "../../skins/useWallpaper";
import { useRouteTurn } from "./routeTurn";
import { changedIn, chatWidth, planMoves, wayOf } from "./turnMoves";

// ONE PAGE TURNS INTO THE NEXT, WITH WHAT THEY SHARE LEFT STANDING (2026-12-31, the owner: the agents board and the
// assistant share their picture, and still the way between them flickered; then: every view as well as these two). How a
// screen turns is the kit's (motion/turn.ts); here is what a desktop window has of its own.
//
// Between a page with the chat beside it and the assistant, which has none, two things move. The chat's column leaves by
// the edge it stands on, or comes in from it. And the box the reader writes in is one box: it travels between the foot of
// the chat and the middle of the assistant's page, its frame changing size around words and presses that keep theirs
// (ChatPane.vue `data-turn-part`). They move by `transform` alone, so the compositor carries them in step with each other
// while the page opened is still being filled in: moved by their width they fell behind the rest, and out of the box.
//
// ANOTHER PAGE, OR ANOTHER SECTION OF ONE, takes its place on a stage (the kit's <Stage>, ShellDesktop.vue and <SplitView>) and is
// no turn of the window. Left to turn it are the ways on which something goes from one place to another: to the assistant and
// back, and to one thing of a page's list (a device's card, an extension's tile), whose mark and name travel.
//
// A sandbox switch is its own arrival (gates/SandboxGate.vue). The rail unrolls by itself (rail/railMorph.ts), shown live
// through the turn of the page beside it.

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
const movingIn = (shell: HTMLElement | undefined, onAssistant: boolean): Parts => {
    const composer = shell === undefined ? undefined : composerIn(shell, onAssistant);
    // What keeps its size in the box to write in while the box changes its own (ChatPane.vue).
    const parts = [...(composer?.querySelectorAll<HTMLElement>(`[data-turn-part]`) ?? [])].map((el) => [el.dataset[`turnPart`], el] as const);
    const chat = onAssistant ? null : shell?.querySelector<HTMLElement>(`[data-area="side-panel"]`);
    const found = [[`chat`, chat] as const, [`composer`, composer] as const, ...parts];
    return new Map(found.flatMap(([name, el]) => (el !== null && el !== undefined && isDrawn(el) ? [[`turn-${name}`, el] as const] : [])));
};

// Whether a stage changes what the navigation puts up: the shell's own for another view, and inside one the stage that says
// it goes by what is another in the address (<Stage by>). Another tab takes all that is on it along.
const isStaged = (shell: HTMLElement | undefined, to: RouteLocationNormalized, from: RouteLocationNormalized): boolean => {
    const has = (by: string): boolean => shell?.querySelector(`[data-area="main"] [data-stage${by}]`) != null;
    if (viewOf(to) !== viewOf(from)) {
        return has(``);
    }
    const changed = changedIn(to, from);
    return changed.includes(`tab`) ? has(`="tab"`) : changed.length > 0 && changed.every((by) => has(`="${by}"`));
};

/**
 * Turns the pages of the shell drawn in `shell`, for as long as it is mounted. `picture` is on through a turn between the
 * board and the assistant: the shell draws the board's own ground on under the chat then, since the board's page ends where
 * the chat begins, and the light on the picture is not the same on both pages: it showed as an edge down the picture.
 * `isPageShown`: a page under what covers it comes back with the whole window changing.
 */
export const usePageTurn = (shell: Readonly<Ref<HTMLElement | undefined>>, isPageShown: () => boolean = () => true): { readonly picture: Readonly<Ref<boolean>> } => {
    const { wallpaper } = useWallpaper();
    const { currentRoute } = useRouter();
    const picture = shallowRef(false);
    useRouteTurn((to, from, popped) => {
        const way = shell.value === undefined ? undefined : wayOf(to, from, popped);
        if (way === undefined || way === `page`) {
            return way === undefined || (isPageShown() && isStaged(shell.value, to, from)) ? undefined : { way };
        }
        return {
            way,
            set: () => {
                picture.value = wallpaper.value !== `none` && (isPage(to, `agents`) || isPage(from, `agents`));
            },
            parts: (opened) => movingIn(shell.value, opened === (way === `to-assistant`)),
            moves: planMoves,
            leads: () => showsHomeChat(currentRoute.value) === (way === `to-assistant`),
            cut: (was, is) => (picture.value ? undefined : { of: way === `to-assistant` ? `old` : `new`, to: `inset(0 ${chatWidth(was, is)}px 0 0)` }),
            over: () => {
                picture.value = false;
            },
        };
    });
    return { picture };
};
