import { join } from "node:path";
import { executableFromCommand, executableFromDesktopEntry, pickBrowser, profileDir, registryValue } from "./launch.js";
import { refIndex } from "./page.js";

test("references are read back, and anything that is not one of ours is refused", () => {
    expect(refIndex("e0")).toBe(0);
    expect(refIndex("e42")).toBe(42);
    expect(refIndex("  e7 ")).toBe(7);
    // A model improvising a CSS selector should get a refusal, not a silent no-op against element 0.
    expect(refIndex("button.submit")).toBe(-1);
    expect(refIndex("#send")).toBe(-1);
    expect(refIndex("")).toBe(-1);
});

// Verbatim reg.exe output, captured from a Windows 11 machine: four spaces between columns, CRLF line endings,
// and a value that contains spaces of its own. Transcribing it loosely is how a parser passes its test and fails
// on the only input it will ever see.
test("a reg.exe answer yields its value, spaces and all", () => {
    const query = [
        "",
        "HKEY_CLASSES_ROOT\\MSEdgeHTM\\shell\\open\\command",
        `    (Default)    REG_SZ    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1`,
        "",
    ].join("\r\n");
    expect(registryValue(query)).toBe(`"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1`);
    expect(registryValue(["", "HKEY_CURRENT_USER\\…\\UserChoice", "    ProgId    REG_SZ    MSEdgeHTM", ""].join("\r\n"))).toBe("MSEdgeHTM");
    expect(registryValue("ERROR: The system was unable to find the specified registry key or value.")).toBeUndefined();
});

test("the registered open command yields the executable without its arguments", () => {
    expect(executableFromCommand(`"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" --single-argument %1`)).toBe(
        "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    );
    expect(executableFromCommand(`C:\\Windows\\System32\\notepad.exe %1`)).toBe("C:\\Windows\\System32\\notepad.exe");
    expect(executableFromCommand("   ")).toBeUndefined();
});

test("a desktop entry yields its Exec without the field codes the launcher substitutes", () => {
    const entry = ["[Desktop Entry]", "Name=Brave Web Browser", "Exec=/usr/bin/brave-browser-stable %U", "Type=Application"].join("\n");
    expect(executableFromDesktopEntry(entry)).toBe("/usr/bin/brave-browser-stable");
    expect(executableFromDesktopEntry("[Desktop Entry]\nName=No Exec Here")).toBeUndefined();
});

// The case this rule exists for, from a real machine: Windows answers "MSEdgeHTM" for https on a PC whose owner
// installed Brave and lives in it, and the automation profile carries nothing of theirs either way.
test("an installed browser beats the one the OS shipped and claimed the association for", () => {
    const brave = "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    expect(pickBrowser(edge, [brave, edge])).toBe(brave);
    expect(pickBrowser("/usr/bin/microsoft-edge", ["/usr/bin/brave-browser", "/usr/bin/microsoft-edge"])).toBe("/usr/bin/brave-browser");
    // Edge is all there is: the fallback is still a working browser, not a refusal.
    expect(pickBrowser(edge, [edge])).toBe(edge);
});

// Found on a real machine mid-switch: ~/.intentic/browser held "Last Version 153.0.4234.48" from Edge, and Chromium
// refuses a profile from a build newer than its own — so a shared directory turns "open Brave instead" into a dialog.
test("each browser automates on a profile of its own", () => {
    const brave = profileDir("C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe");
    const edge = profileDir("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
    expect(brave).not.toBe(edge);
    expect(brave.endsWith(join(".intentic", "browser", "brave"))).toBe(true);
    expect(edge.endsWith(join(".intentic", "browser", "msedge"))).toBe(true);
    // The same browser, whichever path it was found at, keeps the profile it signed in on.
    expect(profileDir("/usr/bin/brave-browser")).toBe(profileDir("/snap/bin/brave-browser"));
});

test("a default the owner actually chose is the one that opens", () => {
    const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const brave = "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
    // Chrome is the OS's answer while Brave outranks it in the guesses; the answer wins, since it is a choice.
    expect(pickBrowser(chrome, [brave, chrome])).toBe(chrome);
    // No answer at all (a Firefox default, an OS that would not say): the best-ranked install.
    expect(pickBrowser(undefined, [brave, chrome])).toBe(brave);
    expect(pickBrowser(undefined, [])).toBeUndefined();
});
