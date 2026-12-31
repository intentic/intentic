import { ref, shallowRef } from "vue";
import type { NativeCard, NativeCardRow, NativeFace, NativeMenuRow, NativePress } from "./nativeApp";

// WHAT THE APP'S PRESSES ON THE BOARD'S CARDS RUN. The app is told a card's words and the names of its presses
// (nativeApp.ts `NativeCard`); what a press does stays here, kept by whoever told the cards (native/nativeCards.ts), so the
// app holds no rule of any of them.

export interface LivePress extends NativePress {
    readonly run?: () => void;
}
export type LiveCardRow = Omit<NativeCardRow, `presses`> & { readonly presses?: readonly LivePress[] };
interface Pressed {
    readonly presses?: readonly LivePress[];
    readonly rows?: readonly LiveCardRow[];
}
export type LiveCard = Omit<NativeCard, keyof Pressed> & Pressed;
export type LiveFace = Omit<NativeFace, keyof Pressed | `tray`> & Pressed & { readonly tray?: readonly LiveCardRow[] };

/** The card id an agent's own card is pressed under, beside the cards that are no agent's. */
export const faceOf = (agent: string): string => `agent:${agent}`;

const barePress = ({ run: _run, ...press }: LivePress): NativePress => press;
const bareRow = ({ presses, ...row }: LiveCardRow): NativeCardRow => (presses === undefined ? row : { ...row, presses: presses.map(barePress) });

const bareOf = ({ presses, rows }: Pressed): Pick<NativeCard, keyof Pressed> => ({
    ...(rows === undefined ? {} : { rows: rows.map(bareRow) }),
    ...(presses === undefined ? {} : { presses: presses.map(barePress) }),
});

/** A card, or an agent's face, without what its presses run, as it crosses to the app. */
export const bareCard = ({ presses, rows, ...card }: LiveCard): NativeCard => ({ ...card, ...bareOf({ presses, rows }) });
export const bareFace = ({ presses, rows, tray, ...face }: LiveFace): NativeFace => ({
    ...face,
    ...bareOf({ presses, rows }),
    ...(tray === undefined ? {} : { tray: tray.map(bareRow) }),
});

let live: readonly (Pressed & { readonly id: string })[] = [];
export const keepCards = (cards: readonly LiveCard[], faces: readonly LiveFace[] = []): void => {
    live = [...cards, ...faces.map(({ agent, presses, rows, tray }) => ({ id: faceOf(agent), presses, rows: [...(rows ?? []), ...(tray ?? [])] }))];
};

export interface LiveMenuRow extends NativeMenuRow {
    readonly run?: () => void;
}
const bareMenuRow = ({ run: _run, ...row }: LiveMenuRow): NativeMenuRow => row;
/** The card id an open menu's rows are pressed under. */
const menuOf = (agent: string): string => `menu:${agent}`;
let menus: ((agent: string) => readonly LiveMenuRow[]) | undefined;
let opened: Pressed & { readonly id: string } = { id: `` };
/** Whoever knows the agents answers what their menus hold; undefined once nobody does. */
export const answerMenus = (answer: typeof menus): void => {
    menus = answer;
};
/** The rows of an agent's menu the app does not draw itself, as it opens that menu; what they run is kept until the next. */
export const nativeMenu = (agent: string): readonly NativeMenuRow[] => {
    const rows = menus?.(agent) ?? [];
    opened = { id: menuOf(agent), presses: rows };
    return rows.map(bareMenuRow);
};

/** False for a card, a row or a press gone since the app drew it: what stands now is on its way there. */
export const nativeCardPressed = (card: string, press: string, row?: string): boolean => {
    const held = card === opened.id ? opened : live.find(({ id }) => id === card);
    const run = (row === undefined ? held : held?.rows?.find(({ id }) => id === row))?.presses?.find(({ id }) => id === press)?.run;
    run?.();
    return run !== undefined;
};

/** When the app last asked for the cards as of now. */
export const cardsAskedAt = ref(0);
export const tellCardsAgain = (): void => {
    cardsAskedAt.value = Date.now();
};

/** What the app's search asks this page for: the earlier chats no card stands for (native/nativeEarlier.ts). */
export const searchAsked = shallowRef<{ readonly query: string; readonly matchCase: boolean }>();
export const askEarlier = (query: string, matchCase: boolean): void => {
    searchAsked.value = { query, matchCase };
};
