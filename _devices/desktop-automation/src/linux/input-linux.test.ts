import { noInputMessage, unknownKeyIn, ydotoolScrollArgs } from "./input-linux.js";

/* xdotool answers an unknown key name on stderr and exits 0, so a press of it looked like it worked. */

test("a key name xdotool does not know is read off what it said", () => {
    expect(unknownKeyIn("(symbol) No such key name 'NotAKey'. Ignoring it.\n")).toBe("NotAKey");
    expect(unknownKeyIn("(symbol) No such key name 'ctrl+NotAKey'. Ignoring it.\n(symbol) No such key name 'ctrl+NotAKey'. Ignoring it.\n")).toBe("ctrl+NotAKey");
});

test("anything else it says is not an unknown key", () => {
    expect(unknownKeyIn("")).toBeUndefined();
    expect(unknownKeyIn("Warning: something else\n")).toBeUndefined();
});

/* ydotool's wheel takes its notches as -x and -y, REL_WHEEL's sign (positive is up); it was handed a flag it lacks. */
test("ydotool scrolls by -y for the wheel and -x for the tilt, up and right positive", () => {
    expect(ydotoolScrollArgs("down", 3)).toEqual(["mousemove", "--wheel", "-x", "0", "-y", "-3"]);
    expect(ydotoolScrollArgs("up", 1)).toEqual(["mousemove", "--wheel", "-x", "0", "-y", "1"]);
    expect(ydotoolScrollArgs("right", 2.4)).toEqual(["mousemove", "--wheel", "-x", "2", "-y", "0"]);
    expect(ydotoolScrollArgs("left", 0)).toEqual(["mousemove", "--wheel", "-x", "-1", "-y", "0"]);
});

test("with no way to type, the person is told what they can do about it", () => {
    const said = noInputMessage("type", "GNOME on Wayland", "it has no Remote Desktop portal");
    expect(said).toContain("it runs GNOME on Wayland, and it has no Remote Desktop portal");
    expect(said).toContain("xdg-desktop-portal-gnome");
    expect(said).toContain("wtype");
    expect(said).toContain("Xorg session");
});
