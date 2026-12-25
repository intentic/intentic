/// <reference types="bun" />
/// <reference types="@intentic/testing/globals" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ONE_LINER_VERBS, type ResolvedOneLiner } from "@intentic/constants";
import { injectPs1, injectSh, parseVerbRoute, refusalScript, resolveVerbRequest, scriptUrlOf, type VerbRequest } from "./worker-verbs";

const SCRIPTS = resolve(import.meta.dir, "../../public/scripts");
const script = (file: string): string => readFileSync(resolve(SCRIPTS, file), "utf8");

const CURL = "curl/8.4.0";
const PS51 = "Mozilla/5.0 (Windows NT; Windows NT 10.0; en-US) WindowsPowerShell/5.1.19041.3031";
const PWSH = "Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0.19041; en-US) PowerShell/7.4.1";

const route = (path: string, ua: string | null = CURL): VerbRequest => {
    const parsed = parseVerbRoute(path, ua);
    if (parsed === undefined) {
        throw new Error(`${path} is not a verb route`);
    }
    return parsed;
};

const ok = (path: string, ua: string | null = CURL): ResolvedOneLiner => {
    const resolved = resolveVerbRequest(route(path, ua));
    if ("error" in resolved) {
        throw new Error(resolved.error);
    }
    return resolved;
};

const refused = (path: string): string => {
    const resolved = resolveVerbRequest(route(path));
    if (!("error" in resolved)) {
        throw new Error(`${path} was served`);
    }
    return resolved.error;
};

// What a request serves, as the Worker composes it.
const serve = (path: string, ua: string | null = CURL): string => {
    const request = route(path, ua);
    const resolved = ok(path, ua);
    return request.shell === "ps1"
        ? injectPs1(script(resolved.files.ps1), resolved)
        : injectSh(script(resolved.files.sh), resolved, scriptUrlOf("intentic.dev", request));
};

describe("the route", () => {
    test.each([
        ["/update/sandbox-abc", PS51, "ps1", false],
        ["/update/sandbox-abc", PWSH, "ps1", false],
        ["/update/sandbox-abc", CURL, "sh", false],
        ["/update/sandbox-abc", null, "sh", false],
        ["/update/sandbox-abc.ps1", CURL, "ps1", true],
        ["/update/sandbox-abc.sh", PWSH, "sh", true],
    ] as const)("%s asked by %s is served as %s", (path, ua, shell, forced) => {
        expect(route(path, ua)).toEqual({ verb: "update", args: ["sandbox-abc"], shell, forced });
    });

    test("a path whose first segment is no verb is not one", () => {
        expect(["/docs/setup", "/", "/constructor/x"].map((path) => parseVerbRoute(path, CURL))).toEqual([undefined, undefined, undefined]);
    });
});

describe("every verb", () => {
    const cases: readonly [path: string, sh: string, ps1: string, shFile: string][] = [
        ["/setup/Abc123XYZ", "set -- 'Abc123XYZ'", "-SetupCode 'Abc123XYZ'", "connect.sh"],
        ["/setup/Abc123XYZ/my-project", "set -- 'Abc123XYZ'", "-SetupCode 'Abc123XYZ' -SyncDir '~/intentic/my-project'", "connect.sh"],
        ["/fix/Q7XK-2M9P", "set -- 'Q7XK-2M9P'", "-Code 'Q7XK-2M9P'", "fix.sh"],
        ["/update/sandbox-abc", "set -- 'sandbox-abc'", "-Slug 'sandbox-abc'", "recreate.sh"],
        ["/rollback/sandbox-abc", "set -- 'sandbox-abc' '--rollback'", "-Slug 'sandbox-abc' -Rollback", "recreate.sh"],
        ["/restart/sandbox-abc", "set -- 'sandbox-abc' '--restart'", "-Slug 'sandbox-abc' -Restart", "recreate.sh"],
        ["/rebuild/sandbox-abc/0123abcd", "set -- 'sandbox-abc' '0123abcd'", "-Slug 'sandbox-abc' -Hash '0123abcd'", "recreate.sh"],
        ["/remove/sandbox-abc", "set -- 'sandbox-abc' '--yes'", "-Slug 'sandbox-abc' -Yes", "cleanup.sh"],
        ["/remove", "set --", "", "cleanup.sh"],
        // Uninstall alone keeps what the person typed after the URL.
        ["/uninstall", 'set -- "$@"', "@args", "uninstall.sh"],
        ["/device/Sandbox-ABC.intentic.app/AB12-CD34", "set -- 'sandbox-abc.intentic.app' 'AB12-CD34'", "-Sandbox 'sandbox-abc.intentic.app' -Code 'AB12-CD34'", "device.sh"],
        ["/sync/sandbox-abc.intentic.app/AB12CD34", "set -- 'sandbox-abc.intentic.app' 'AB12CD34'", "-Sandbox 'sandbox-abc.intentic.app' -Code 'AB12CD34'", "sync.sh"],
    ];

    test("is in the table", () => {
        expect([...new Set(cases.map(([path]) => path.split("/")[1]))].toSorted()).toEqual([...ONE_LINER_VERBS].toSorted());
    });

    test.each(cases)("%s serves its script with its arguments", (path, sh, ps1, shFile) => {
        expect(ok(path).files.sh).toBe(shFile);
        expect(serve(path, CURL).split("\n").slice(0, 2)).toEqual(["#!/bin/sh", sh]);
        const block = serve(path, PWSH);
        expect(block.endsWith(ps1 === "" ? "\n}\n" : `\n} ${ps1}\n`)).toBe(true);
        // Comments (the help block) are not statements; the first code is the block's `param(`, or PowerShell refuses it.
        const code = block.slice("& {\n".length).replaceAll(/<#[\s\S]*?#>/gu, "").replaceAll(/^\s*#.*$/gmu, "");
        expect(code.trimStart()).toMatch(/^(?:\[CmdletBinding\(.*\)\]\s*)?param\(/u);
    });

    test("the script learns the URL it came from and a sync folder, before its own first line", () => {
        expect(serve("/setup/Abc123XYZ/my-project").split("\n").slice(2, 4)).toEqual([
            "INTENTIC_SCRIPT_URL='https://intentic.dev/setup/Abc123XYZ/my-project'",
            "SYNC_DIR='~/intentic/my-project'; export SYNC_DIR",
        ]);
        expect(scriptUrlOf("intentic.dev", route("/update/sandbox-abc.sh"))).toBe("https://intentic.dev/update/sandbox-abc.sh");
    });
});

describe("refusals", () => {
    // Anything a shell would read as more than a word, or `ic` as a flag, is refused before anything is served.
    test.each([
        "/update/$(reboot)",
        "/update/a'b",
        "/update/sandbox;rm",
        "/update/%27x%27",
        "/update/Sandbox",
        "/fix/abc`id`",
        "/fix/--yes",
        "/fix/-y.ps1",
        "/setup/abc def ghi",
        "/setup/short",
        "/setup/Abc123XYZ/My_Folder",
        "/remove/..",
        "/rebuild/sandbox-abc/NOTHEX00",
        "/device/evil.com'$(id)/AB12CD34",
        "/device/127.0.0.1/AB12CD34",
        "/device/localhost/AB12CD34",
        "/device/host.example.com:8443/AB12CD34",
        "/sync/host.example.com/AB12",
    ])("%s", (path) => {
        expect(refused(path)).toMatch(/^That is not a valid .+\.$/u);
    });

    test("the wrong number of arguments", () => {
        expect(["/update", "/update/a1/b2", "/remove/sandbox-abc/more", "/uninstall/everything", "/setup"].map(refused)).toEqual([
            "update takes a sandbox name.",
            "update takes a sandbox name.",
            "remove takes an optional sandbox name.",
            "uninstall takes nothing after it.",
            "setup takes a setup code and an optional sync folder.",
        ]);
    });

    test("a shell is told why, where `curl -f | sh` and 5.1's irm would hide the 400", () => {
        expect(refusalScript("sh", "update takes a sandbox's name.", CURL)).toStartWith("#!/bin/sh\nprintf '%s\\n' 'error: update takes a sandbox'\\''s name.'");
        const ps1 = refusalScript("ps1", "update takes a sandbox's name.", PS51);
        expect(ps1).toContain("[Console]::Error.WriteLine('error: update takes a sandbox''s name.')");
        // Never `exit` under iex: it would close the person's window.
        expect(ps1).not.toMatch(/\bexit\b/u);
        // A browser reads the plain 400 as it is.
        expect(refusalScript("sh", "x", "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0")).toBeUndefined();
    });
});

describe("injection", () => {
    const resolved = ok("/update/sandbox-abc");

    test.each([
        ["a shebang", "#!/bin/sh\nset -eu\n", "#!/bin/sh\nset -- 'sandbox-abc'\n"],
        ["no shebang", "set -eu\n", "set -- 'sandbox-abc'\n"],
        ["nothing after the shebang", "#!/bin/sh", "#!/bin/sh\nset -- 'sandbox-abc'\n"],
        ["a CRLF shebang", "#!/bin/sh\r\necho\r\n", "#!/bin/sh\r\nset -- 'sandbox-abc'\n"],
    ])("the arguments come first in a script with %s", (_, text, start) => {
        expect(injectSh(text, resolved, "https://x.dev/u")).toStartWith(start);
    });

    test("a typed verb passes the person's own arguments on, after the URL's", () => {
        const typed: ResolvedOneLiner = { ...resolved, typed: true };
        expect(injectSh("#!/bin/sh\n", typed, "https://x.dev/u")).toStartWith("#!/bin/sh\nset -- 'sandbox-abc' \"$@\"\n");
        // A byte-order mark never lands inside the block ahead of `param`.
        expect(injectPs1("\uFEFFparam([string]$Slug)\n$Slug", typed)).toBe("& {\nparam([string]$Slug)\n$Slug\n} -Slug 'sandbox-abc' @args\n");
    });

    test("a URL that could break the quoting is refused", () => {
        expect(() => injectSh("#!/bin/sh\n", resolved, "https://x.dev/'")).toThrow();
    });
});
