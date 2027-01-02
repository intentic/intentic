import { createHash } from "node:crypto";
import {
    decodeToolOutput,
    linuxDesktopEntry,
    macLaunchAgentXml,
    systemdUserUnit,
    windowsBeforeSignInTaskXml,
    windowsTaskDrift,
    windowsTaskXml,
    type AutostartSpec,
} from "./autostart.js";
import type { CliLauncher } from "./launcher.js";

const LAUNCH_AGENT = { label: "dev.intentic.machine" } as const;
const SPEC: AutostartSpec = {
    id: "intentic-machine",
    windowsRunValue: "IntenticMachine",
    desktopName: "Intentic Machine",
    desktopComment: 'Keep this PC & its sandboxes connected (<"local">)',
    logPath: "C:\\Users\\A & B\\.intentic\\machine\\machine.log",
    launchAgent: LAUNCH_AGENT,
    detachedArgs: ["run"],
    foregroundArgs: ["run", "--foreground"],
    beforeSignInArgs: ["run", "--foreground", "--before-sign-in"],
    failureNote: (reason) => reason,
};
const LAUNCHER: CliLauncher = ["C:\\Users\\A & B\\.intentic\\machine\\bin\\intentic-machine.exe"];
const STUB = "C:\\Users\\A & B\\.intentic\\machine\\bin\\intentic-launch.exe";

const digest = (items: readonly string[]): string => createHash("sha256").update(items.join("\n")).digest("hex").slice(0, 16);

test("windowsTaskDrift, windowsTaskXml and decodeToolOutput avoid per-call RegExp compilations and redundant replaceAll scans", () => {
    const wanted = windowsTaskXml(SPEC, LAUNCHER, STUB, "HOST\\user");
    const exported = wanted
        .replace("<LogonTrigger>", '<LogonTrigger id="logon">')
        .replace("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>", "")
        .replace("<Enabled>true</Enabled>\n    <Hidden>", "<Hidden>")
        .replace("<IdleSettings>", "<IdleSettings>\n      <Duration>PT10M</Duration>\n      <Enabled>false</Enabled>")
        .replaceAll("&quot;", '"');
    const drifted = exported.replace(/"--wait" /, "").replace(/<RestartOnFailure>[\s\S]*?<\/RestartOnFailure>/, "");
    const buffers = [
        Buffer.from(`\uFEFF${exported}`, "utf16le"),
        Buffer.from(exported, "utf16le"),
        Buffer.from(`\uFEFF${wanted}`, "utf8"),
        Buffer.from(wanted, "utf8"),
    ];

    let ops = 0;
    const OrigRegExp = globalThis.RegExp;
    const replaceAllSpy = jest.spyOn(String.prototype, "replaceAll");

    globalThis.RegExp = new Proxy(OrigRegExp, {
        construct(target, args, newTarget) {
            ops += 1;
            return Reflect.construct(target, args, newTarget);
        },
        apply(target, _thisArg, args: [string | RegExp, string?]) {
            ops += 1;
            return target(args[0], args[1]);
        },
    });

    const results: string[] = [];
    let decodedChars = 0;
    try {
        for (let i = 0; i < 500; i += 1) {
            const generated = windowsTaskXml(SPEC, LAUNCHER, STUB, "HOST\\user");
            const cleanDrift = windowsTaskDrift(exported, generated);
            const dirtyDrift = windowsTaskDrift(drifted, generated);
            if (i === 0) {
                results.push(
                    cleanDrift.join(","),
                    dirtyDrift.join(","),
                    generated,
                    windowsBeforeSignInTaskXml(SPEC, LAUNCHER, STUB, "HOST\\user"),
                    linuxDesktopEntry(SPEC, LAUNCHER),
                    macLaunchAgentXml(SPEC, LAUNCH_AGENT, LAUNCHER),
                    systemdUserUnit(SPEC, LAUNCHER),
                );
            }
            decodedChars += decodeToolOutput(buffers[i % buffers.length]!).length;
        }
        const measured = ops + replaceAllSpy.mock.calls.length;

        globalThis.RegExp = OrigRegExp;
        replaceAllSpy.mockRestore();

        expect(results[0]).toBe("");
        expect(results[1]).toBe("arguments,restart");
        const result = `${results[1]} ${decodedChars} ${digest(results)}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-autostart-xml ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        globalThis.RegExp = OrigRegExp;
        replaceAllSpy.mockRestore();
    }
});
