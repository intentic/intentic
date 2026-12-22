import { drivableBrowser } from "./on-screen.js";

test("the browsers on-screen starts drivable are the Chromium family, by the command's file name", () => {
    for (const command of [
        "/root/.cache/ms-playwright/chromium-1200/chrome-linux/chrome",
        "/usr/bin/chromium",
        "chromium-browser",
        "google-chrome-stable",
        "/opt/brave.com/brave/brave-browser",
        "microsoft-edge",
    ]) {
        expect(drivableBrowser([command, "--new-window"])).toBe(true);
    }
    for (const command of ["firefox", "/usr/bin/flatpak", "chrome-sandbox", "electron", "my-chromium-fork"]) {
        expect(drivableBrowser([command])).toBe(false);
    }
    expect(drivableBrowser([])).toBe(false);
});
