import { DeadlineArgumentsSchema, deviceDeadlineOf, programInCall } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { ProgramArgumentsSchema } from "@intentic/sandbox-contract/policy/device-programs";
import { z } from "zod";

// WHICH CALLS USE A PHONE'S SCREEN, for the lease on it (phone-leases.ts): the android tools that act on it or read it as
// it stands, and a program run on its computer that drives it through adb, which is how nearly half of the audit's phone
// work went (1,270 shell calls named adb). A listing of the phones and a read of the log disturb nobody and are not asked.

const USES_PHONE: ReadonlySet<string> = new Set(["android_screenshot", "android_ui_elements", "android_act", "android_shell", "android_install"]);

// adb with a verb that reaches the phone itself, as a shell or PowerShell line spells it: `adb -s R5C shell …`,
// `& "$sdk\adb.exe" install app.apk`, `& $adb exec-out screencap`. Its options before the verb say which phone.
const ADB =
    /adb(?:\.exe)?["'}]?((?:\s+-(?:[deaH]\b|[stLPT]\s+\S+))*)\s+(?:shell|exec-out|exec-in|install(?:-multiple)?|uninstall|push|pull|sync|reboot|root|unroot|remount|emu)\b/u;
const SERIAL = /-s\s+["']?([^\s"']+)/u;

// How long an install may take on the phone: the computer's own deadline for it (android.ts INSTALL_MS).
const INSTALL_MS = 5 * 60_000;

const CallSchema = z.object({
    method: z.literal("tools/call"),
    params: z.object({ name: z.string(), arguments: z.looseObject({}).catch({}).default({}) }),
});
const SerialSchema = z.object({ serial: z.string().min(1).optional().catch(undefined) });

type CallArguments = z.infer<typeof CallSchema>["params"]["arguments"];

const busyMsOf = (name: string, args: CallArguments): number => {
    const deadline = deviceDeadlineOf(name, DeadlineArgumentsSchema.catch({}).parse(args));
    return deadline === undefined || deadline === "quick" ? 0 : deadline.ms;
};

/** The phone a device call uses, by the serial it names, and the longest it may keep it busy; undefined for a call that uses none. Pure. */
export const phoneInCall = (message: unknown): { readonly serial: string | undefined; readonly busyMs: number } | undefined => {
    const call = CallSchema.safeParse(message);
    if (!call.success) {
        return undefined;
    }
    const { name, arguments: args } = call.data.params;
    if (USES_PHONE.has(name)) {
        return { serial: SerialSchema.parse(args).serial, busyMs: name === "android_install" ? INSTALL_MS : busyMsOf(name, args) };
    }
    const program = programInCall(name, ProgramArgumentsSchema.catch({}).parse(args));
    if (program === undefined) {
        return undefined;
    }
    const adb = ADB.exec(program.commandLine);
    return adb === null ? undefined : { serial: SERIAL.exec(adb[1] ?? "")?.[1], busyMs: busyMsOf(name, args) };
};
