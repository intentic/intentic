import { fileUrlRefusal } from "./tool-notes.js";

test.each([
    ["browser_navigate", "file:///work/game/dist/index.html", true],
    ["browser_navigate", " FILE:///tmp/x.html", true],
    ["browser_navigate", "http://localhost:8000/", false],
    ["browser_evaluate", "file:///x", false],
])("%s of %s is refused: %s", (name, url, refused) => {
    expect(fileUrlRefusal({ name, arguments: { url } }) !== undefined).toBe(refused);
});
