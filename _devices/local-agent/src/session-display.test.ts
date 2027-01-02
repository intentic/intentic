import { sessionDisplayIn } from "./session-display.js";

// What a Linux agent or Passwords helper that systemd started before the desktop takes from the user manager (session-display.ts).
describe("the session's display, as the user manager has it", () => {
    test("takes the display variables and nothing else", () => {
        const shown = ["HOME=/home/ana", "DISPLAY=:0", "WAYLAND_DISPLAY=wayland-0", "XDG_SESSION_TYPE=wayland", "XDG_CURRENT_DESKTOP=ubuntu:GNOME", "PATH=/usr/bin", ""].join("\n");
        expect(sessionDisplayIn(shown)).toEqual({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland", XDG_CURRENT_DESKTOP: "ubuntu:GNOME" });
    });

    test("finds none before anyone signed in, and skips a value systemd had to quote", () => {
        expect(sessionDisplayIn("HOME=/home/ana\nPATH=/usr/bin\n")).toEqual({});
        expect(sessionDisplayIn("XAUTHORITY=$'/tmp/odd\\nname'\nDISPLAY=:1")).toEqual({ DISPLAY: ":1" });
        expect(sessionDisplayIn("DISPLAY=$\n'quoted\n")).toEqual({ DISPLAY: "$" });
        expect(sessionDisplayIn("MY_DISPLAY=:9\nFOO=DISPLAY=:8\nDISPLAY=:0\nDISPLAY=:1\nDISPLAY=\n")).toEqual({ DISPLAY: ":1" });
        expect(sessionDisplayIn("DISPLAY=DISPLAY=:0\n")).toEqual({ DISPLAY: "DISPLAY=:0" });
    });
});
