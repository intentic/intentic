import { caskApps } from "./macos-apps.js";

// A Mac's app came from a Homebrew cask when the cask put its bundle in place; brew says which, as JSON.
test("each installed cask's app bundles are its, by bundle name", () => {
    const info = JSON.stringify({
        formulae: [],
        casks: [
            { token: "gimp", artifacts: [{ app: ["GIMP.app"] }, { zap: [{ trash: "~/Library/GIMP" }] }] },
            { token: "libreoffice", artifacts: [{ app: ["LibreOffice.app", { target: "x" }] }, { binary: ["soffice"] }] },
            { token: "font-x", artifacts: [{ font: ["x.ttf"] }] },
        ],
    });
    expect(caskApps(info)).toEqual(
        new Map([
            ["GIMP.app", "gimp"],
            ["LibreOffice.app", "libreoffice"],
        ]),
    );
    expect(caskApps("")).toEqual(new Map());
});
