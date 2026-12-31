import { goingReasonOf } from "./last-word.js";

describe("the sandbox's last word", () => {
    it.each([
        // `docker stop`, or the computer going down in order: nobody named it, and nobody is told of it.
        [undefined, "stop"],
        [{ by: "owner", action: "stop" }, "stop"],
        [{ by: "ic", action: "stop" }, "stop"],
        // Its own idle-stop.
        [{ by: "daemon", action: "stop" }, "sleep"],
        [{ by: "keeper", action: "restart" }, "restart"],
        [{ by: "daemon", action: "restart" }, "restart"],
        [{ by: "ic", action: "update" }, "update"],
        [{ by: "ic", action: "swap" }, "update"],
        [{ by: "owner", action: "recreate" }, "update"],
        [{ by: "desktop", action: "rebuild" }, "update"],
        [{ by: "ic", action: "reshape" }, "update"],
        // A word from a writer newer than this daemon says nothing to anybody rather than something wrong.
        [{ by: "ic", action: "hibernate" }, "stop"],
    ] as const)("%j is said as %s", (intent, why) => {
        expect(goingReasonOf(intent)).toBe(why);
    });
});
