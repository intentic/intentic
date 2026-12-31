import type { LocalBrowserListed, LocalBrowserRoom, LocalBrowserRoster } from "../../../app/environments/localHost";
import { hasRoom, roomFace } from "./deskRoom";

// What stands in the middle of Intentic OS's desktop: the assistant's page, or why it is not there.

const OWN: LocalBrowserListed = { id: `own1`, name: `Office PC`, own: true };
const roster = (...sandboxes: LocalBrowserListed[]): LocalBrowserRoster => ({ signedIn: true, sandboxes });
const THERE: LocalBrowserRoom = { is: `there`, laid: true };

it.each<[string, LocalBrowserRoster | undefined, LocalBrowserRoom | undefined, string, boolean]>([
    [`nobody is signed in`, { signedIn: false, sandboxes: [] }, undefined, `signedOut`, false],
    [`there is no sandbox at all`, roster(), undefined, `none`, false],
    [`this PC's is still being made, whatever others there are`, roster({ ...OWN, making: {} }, { id: `a`, name: `A` }), undefined, `making`, false],
    [`that failed`, roster({ ...OWN, making: { failed: `The disk is full.` } }), undefined, `makingFailed`, false],
    [`it is not known yet who is`, undefined, undefined, `coming`, true],
    [`its page is on its way`, roster(OWN), { is: `coming`, laid: false }, `coming`, true],
    [`it is there and not on screen yet`, roster(OWN), { is: `there`, laid: false }, `coming`, true],
    [`it is on screen`, roster(OWN), THERE, `laid`, true],
    // It is tried again by itself, and is laid where it stood.
    [`it cannot be reached`, roster(OWN), { is: `failed`, laid: false }, `failed`, true],
])(`where %s`, (_what, who, room, is, keepsRoom) => {
    const face = roomFace(who, room);
    expect([face.is as string, hasRoom(face)]).toEqual([is, keepsRoom]);
});
