import { type CSSProperties, shallowRef } from "vue";

/** One soft pool of the Sunset look's lit picture over the one at rest (sunset.css `.board-light`). */
export interface Light {
    // The pool's middle and its reach, in the board's own pixels, and how strong it is, 0 to 1.
    readonly x: number;
    readonly y: number;
    readonly reach: number;
    readonly strength: number;
}

export const lightStyle = ({ x, y, reach, strength }: Light): CSSProperties => ({
    "--light-x": `${x}px`,
    "--light-y": `${y}px`,
    "--light-reach": `${reach}px`,
    opacity: strength,
});

/** The light the agents board was last seen in (features/agents/board/BoardLight.vue), for a ground painted as the board's
 *  own to stand in (LastLight.vue). */
export const lastLight = shallowRef<Light>();

/** Sunset's own picture, the one the light above is let through over. */
export const duskWorn = (skin: string | undefined, wallpaper: string | undefined): boolean => skin === `sanctum-sunset` && wallpaper === `sunset`;
