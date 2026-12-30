import { KeyringUnavailable } from "@intentic/keyring";
import { elevatedScriptCommand } from "../admin/elevated.js";
import { supportOf } from "./keyring-status.js";
import { nobodyToAsk, serviceDown } from "./service.js";

/* How Passwords' one administrator's yes is asked, UAC on Windows and pkexec on Linux. Neither prompt is shown here. */

describe("whether this computer can keep passwords", () => {
    const RELEASE = "/usr/lib/intentic-os/release.json";
    const linuxWith = (...paths: string[]) => supportOf("linux", { PATH: "/usr/bin" }, (path) => paths.includes(path));

    test("Intentic OS has it built in, one from before that says what to do, and other systems need their service", () => {
        expect(linuxWith(RELEASE, "/usr/bin/intentic-keyring")).toEqual({ canSetUp: true, platform: "linux", builtIn: true });
        expect(linuxWith(RELEASE)).toMatchObject({ canSetUp: false, why: expect.stringContaining("Update Intentic OS") });
        expect(linuxWith()).toMatchObject({ canSetUp: false, why: expect.stringContaining("systemd") });
        expect(supportOf("win32")).toEqual({ canSetUp: true, platform: "windows" });
    });
});

describe("the administrator's yes", () => {
    test("runs a script as sh under pkexec, and as PowerShell's encoded command through UAC", () => {
        expect(elevatedScriptCommand("systemctl stop x", "linux")).toEqual({ command: "pkexec", args: ["sh", "-c", "systemctl stop x"] });
        const windows = elevatedScriptCommand("Stop-ScheduledTask -TaskName 'x'", "win32").args.at(-1) ?? "";
        expect(windows).toContain("-Verb RunAs");
        // Encoded, so no quote in the script can end the outer command's string.
        expect(windows).toContain(`'-EncodedCommand','${Buffer.from("Stop-ScheduledTask -TaskName 'x'", "utf16le").toString("base64")}'`);
    });
});

describe("a service installed and silent", () => {
    test("is the helper answering no-keyring, not a keyring that is down or refusing something else", () => {
        expect(serviceDown({ ok: false, code: "no-keyring", refusal: "Passwords' service is not running yet." })).toBe(true);
        expect(serviceDown({ ok: false, code: "locked", refusal: "Locked." })).toBe(false);
        expect(serviceDown(new KeyringUnavailable("no pipe"))).toBe(false);
    });
});

describe("an update the keyring cannot ask about", () => {
    test("is a no that nobody was there to give, which the administrator's yes stands in for", () => {
        expect(
            nobodyToAsk({
                ok: false,
                refusal: "Nobody could be asked: no passphrase prompt could be shown: nobody is signed in to ask: Passwords' session helper starts at sign-in.",
            }),
        ).toBe(true);
        expect(nobodyToAsk({ ok: false, refusal: "You said no to updating the keyring." })).toBe(false);
    });
});
