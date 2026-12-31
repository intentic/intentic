import type { LocalBrowserListed, LocalBrowserRoom, LocalBrowserRoster } from "../../../app/environments/localHost";
import { ownOf } from "../newTab/tabApps";

/** What stands where the assistant does on Intentic OS: its page, or why it is not there. */
export type RoomFace =
    /** Nobody is signed in, or somebody with no sandbox at all. */
    | { readonly is: `signedOut` | `none` }
    /** The sandbox this PC came with is still being made, or could not be. */
    | { readonly is: `making`; readonly box: LocalBrowserListed; readonly share: number | undefined }
    | { readonly is: `makingFailed`; readonly box: LocalBrowserListed; readonly why: string }
    /** Its page is on its way, on screen, or cannot be reached. Only these have room for it. */
    | { readonly is: `coming` | `laid` | `failed` };

/** The same as the app has it (its browser/room.rs `whose`), which has none for a person with nobody to talk to. Pure. */
export const roomFace = (roster: LocalBrowserRoster | undefined, room: LocalBrowserRoom | undefined): RoomFace => {
    if (roster?.signedIn === false) {
        return { is: `signedOut` };
    }
    const own = ownOf(roster?.sandboxes ?? []);
    if (own?.making !== undefined) {
        const { failed, share } = own.making;
        return failed === undefined ? { is: `making`, box: own, share } : { is: `makingFailed`, box: own, why: failed };
    }
    if (roster !== undefined && roster.sandboxes.length === 0) {
        return { is: `none` };
    }
    if (room?.laid === true) {
        return { is: `laid` };
    }
    return { is: room?.is === `failed` ? `failed` : `coming` };
};

export const hasRoom = ({ is }: RoomFace): boolean => is === `coming` || is === `laid` || is === `failed`;
