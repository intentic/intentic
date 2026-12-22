import { readDesktopEntry } from "@intentic/desktop-automation/desktop-entries";
import { appImageEntry, appImageEntryPath, slugOf } from "./appimage.js";
import { appImageFolderOf } from "./installed.js";

const PLACES = { apps: "/opt/intentic-appimages", entries: "/usr/local/share/applications" };

describe("slugOf", () => {
    test("makes a folder name of an AppImage's file name", () => {
        expect(slugOf("Kdenlive-25.08.1-x86_64.AppImage")).toBe("kdenlive-25-08-1-x86-64");
        expect(slugOf("org.kde.kdenlive")).toBe("org-kde-kdenlive");
        expect(slugOf("...")).toBe("app");
        expect(slugOf("a".repeat(80))).toHaveLength(48);
    });
});

describe("appImageEntry", () => {
    test("writes an entry the launcher reads back to the folder's AppRun, marked as this source's", () => {
        const folder = '/opt/intentic-appimages/odd $name "x"';
        const text = appImageEntry({ name: "Odd App", comment: "Edits\nthings", folder, icon: `${folder}/.intentic-icon.png`, slug: "odd" });
        const file = appImageEntryPath(PLACES, "odd");
        expect(file).toBe("/usr/local/share/applications/intentic-appimage-odd.desktop");
        const read = readDesktopEntry(text, { id: "intentic-appimage-odd", file }, () => true);
        expect(read).toMatchObject({ shown: true, entry: { name: "Odd App", note: "Edits things", argv: [`${folder}/AppRun`] } });
        expect(appImageFolderOf(PLACES, file, text)).toBe("/opt/intentic-appimages/odd");
    });
});
