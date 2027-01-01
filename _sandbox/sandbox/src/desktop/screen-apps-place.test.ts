import { desktopAppPath } from "./screen-apps-place.js";

test("desktop programs also find Debian games, without displacing commands on the existing path", () => {
    expect(desktopAppPath("/usr/bin:/bin")).toBe("/usr/bin:/bin:/usr/games");
    expect(desktopAppPath("/usr/games:/bin")).toBe("/usr/games:/bin");
    expect(desktopAppPath("")).toBe("/usr/games");
});
