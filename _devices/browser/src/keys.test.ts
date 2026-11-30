import { keyPress } from "./keys.js";

/* One key vocabulary for two dialects: Playwright's, which the sandbox's browser_press_key takes ("Enter", "ArrowLeft",
   "Control+a"), and the desktop tools', which this package took first ("Return", "ctrl+f"). A key that types is sent with
   its text, and a modifier other than Shift types nothing, as a keyboard does. */

test("Playwright's names and the desktop tools' name the same keys", () => {
    expect(keyPress("Enter")).toEqual({ modifiers: 0, key: "Enter", code: "Enter", keyCode: 13, text: "\r" });
    expect(keyPress("Return")).toEqual(keyPress("Enter"));
    expect(keyPress("ArrowLeft")).toEqual({ modifiers: 0, key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, text: "" });
    expect(keyPress("escape")).toEqual(keyPress("Escape"));
    expect(keyPress("F5")).toMatchObject({ key: "F5", keyCode: 116 });
    expect(keyPress("Space")).toEqual({ modifiers: 0, key: " ", code: "Space", keyCode: 32, text: " " });
});

test("a character types itself; an uppercase letter is a shifted press", () => {
    expect(keyPress("a")).toEqual({ modifiers: 0, key: "a", code: "KeyA", keyCode: 65, text: "a" });
    expect(keyPress("A")).toEqual({ modifiers: 8, key: "A", code: "KeyA", keyCode: 65, text: "A" });
    expect(keyPress("Shift+b")).toEqual({ modifiers: 8, key: "B", code: "KeyB", keyCode: 66, text: "B" });
    expect(keyPress("7")).toMatchObject({ code: "Digit7", text: "7" });
    expect(keyPress("/")).toEqual({ modifiers: 0, key: "/", code: "", keyCode: 0, text: "/" });
});

test("modifiers combine in either dialect, and all but Shift type nothing", () => {
    expect(keyPress("Control+a")).toEqual({ modifiers: 2, key: "a", code: "KeyA", keyCode: 65, text: "" });
    expect(keyPress("ctrl+f")).toMatchObject({ modifiers: 2, key: "f", text: "" });
    expect(keyPress("Shift+Tab")).toMatchObject({ modifiers: 8, key: "Tab" });
    expect(keyPress("Control+Alt+Delete")).toMatchObject({ modifiers: 3, key: "Delete" });
    expect(keyPress("ControlOrMeta+Enter", "darwin")).toMatchObject({ modifiers: 4, text: "" });
    expect(keyPress("ControlOrMeta+Enter", "win32")).toMatchObject({ modifiers: 2, text: "" });
    expect(keyPress("Control++")).toMatchObject({ modifiers: 2, key: "+" });
    expect(keyPress("+")).toMatchObject({ modifiers: 0, key: "+", text: "+" });
});

test("a word that is neither a modifier nor a key is refused, not pressed as its first letter", () => {
    expect(keyPress("Hyper+q")).toBeUndefined();
    expect(keyPress("Submit")).toBeUndefined();
    expect(keyPress("")).toBeUndefined();
    expect(keyPress("Control+")).toBeUndefined();
});
