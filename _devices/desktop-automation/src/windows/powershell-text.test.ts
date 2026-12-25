import { clipboardScript, launchScript, windowHandle } from "./apps-windows.js";
import { actScript } from "./elements-windows.js";
import { typeScript } from "./input-windows.js";
import { psText } from "./powershell.js";
import { DesktopError } from "../types.js";

/* The command lines the Windows backend hands powershell.exe, with text an agent chose in them. PowerShell reads ‘ ’ ‚ ‛
   as single quotes as well as ', and `$(...)` and backticks inside double quotes, so any text interpolated into a
   literal can end it and run what follows. Measured on omen (Windows PowerShell 5.1): the value `x’); Write-Output
   INJECTED; (‘y` doubled only ASCII quotes and printed INJECTED. Text must therefore travel as data, and never appear
   in the command line as itself. */

const TEXTS = [
    "It’s fine",
    "x’); Write-Output INJECTED; (‘y",
    "‚low‛ ‘high’",
    "plain 'ascii' quote",
    'double "quotes" and $(Write-Output INJECTED) and `backticks`',
    "naïve 日本語 ✓",
    "line one\nline two",
];

// What a command line may hold between quotes: base64 and nothing else, but the one fixed key the script itself presses.
const literalsOf = (script: string): string[] => [...script.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? "").filter((literal) => literal !== "{ENTER}");

test.each<[string, (text: string) => string]>([
    ["ui_act set_value", (text) => actScript("12345", "42.7.1", "set_value", text)],
    ["clipboard write", clipboardScript],
    ["type", typeScript],
    ["launch", launchScript],
])("%s carries any text as base64 data, never as itself", (_what, scriptOf) => {
    for (const text of TEXTS) {
        const script = scriptOf(text);
        expect(script).not.toContain(text);
        expect(script).not.toMatch(/[‘’‚‛]/);
        for (const literal of literalsOf(script)) {
            expect(literal).toMatch(/^[A-Za-z0-9+/=]*$/);
        }
    }
});

test("the data decodes to the exact text, every kind of quote, newlines and unicode included", () => {
    for (const text of TEXTS) {
        const literal = /FromBase64String\('([A-Za-z0-9+/=]*)'\)/.exec(psText(text))?.[1] ?? "";
        expect(Buffer.from(literal, "base64").toString("utf8")).toBe(text);
    }
});

// Focus once put the id in as `[int64]"<id>"`: a double-quoted string, where `$(…)` runs. It goes in as a number now.
test("a window id reaches the focus script as digits, and anything else is refused before a script is built", () => {
    expect(windowHandle("132456")).toBe("132456");
    expect(windowHandle("-2147221222")).toBe("-2147221222");
    for (const id of ["1$(Start-Process calc)", '1"; Start-Process calc; "', "0x1A", "1e3", " 12", "12 ", "", "99999999999999999999"]) {
        expect(() => windowHandle(id)).toThrow(DesktopError);
    }
});
