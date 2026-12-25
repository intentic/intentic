import { othersInstalled } from "./leftovers-windows.js";

/* Whether the shared parts of hardened mode (the service's program, the root folder, the task folder) may go: only when
   no other user of the PC still has a hardened keyring, read off the markers beside the root. */

const SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const OTHER = "S-1-5-21-1111111111-2222222222-3333333333-1002";

test.each([
    [false, ["bin", SID, `${SID}.door.json`]],
    [false, [`${SID.toLowerCase()}.hardened`]],
    [true, [`${OTHER}.hardened`]],
    [true, ["bin", `${OTHER}.HARDENED`]],
])("another user still has one: %p for %p, whatever case Windows lists a marker in", (others, names) => {
    expect(othersInstalled(names, SID)).toBe(others);
});
