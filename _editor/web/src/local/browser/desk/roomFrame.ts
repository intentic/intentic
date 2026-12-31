import type { LocalBrowserRoomPlace } from "../../../app/environments/localHost";

/** What of this page the assistant's own page is laid over (usePageStage.ts), while there is room for it. */
export interface RoomFrame {
    readonly element: HTMLElement;
    /** Over what is in front, and over this page with it. */
    readonly over: boolean;
}

/** Where that is now; nowhere while it is not drawn. */
export const roomPlaceOf = (frame: RoomFrame | undefined): LocalBrowserRoomPlace | undefined => {
    if (frame === undefined) {
        return undefined;
    }
    const { x, y, width, height } = frame.element.getBoundingClientRect();
    return width === 0 || height === 0 ? undefined : { x, y, width, height, over: frame.over };
};
