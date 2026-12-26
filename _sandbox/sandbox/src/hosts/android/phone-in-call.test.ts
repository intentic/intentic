import { phoneInCall } from "./phone-in-call.js";

const call = (name: string, args: Record<string, unknown> = {}) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
});

test("the tools that act on a phone or read its screen use it, by the serial they name", () => {
    expect(phoneInCall(call("android_screenshot"))).toEqual({ serial: undefined, busyMs: 0 });
    expect(phoneInCall(call("android_act", { serial: "R5CY", action: "home" }))).toEqual({ serial: "R5CY", busyMs: 0 });
    expect(phoneInCall(call("android_shell", { command: "am start -n a/b", timeoutMs: 300_000 }))).toEqual({ serial: undefined, busyMs: 300_000 });
    expect(phoneInCall(call("android_install", { path: "C:/a.apk" }))).toEqual({ serial: undefined, busyMs: 300_000 });
});

test("a listing, the log and everything that is no phone's use none", () => {
    for (const name of ["android_devices", "android_logcat", "screenshot", "read_file"]) {
        expect(phoneInCall(call(name))).toBeUndefined();
    }
    expect(phoneInCall({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toBeUndefined();
    expect(phoneInCall("not a message")).toBeUndefined();
});

test("adb run on the computer uses the phone it names", () => {
    const run = (command: string) => phoneInCall(call("run_command", { command, timeoutMs: 5_000 }));
    expect(run('& "$env:LOCALAPPDATA\\Android\\Sdk\\platform-tools\\adb.exe" install -r app.apk')).toEqual({ serial: undefined, busyMs: 5_000 });
    expect(run('$adb="$env:LOCALAPPDATA\\Android\\adb.exe"; & $adb -s R5CY10 shell input tap 1 2')).toEqual({ serial: "R5CY10", busyMs: 5_000 });
    expect(run("adb -d exec-out screencap -p > a.png")).toEqual({ serial: undefined, busyMs: 5_000 });
    for (const quiet of ["adb devices -l", "adb -s R5CY10 logcat -d", "adb kill-server", "echo adb; shell", "Get-Process adb"]) {
        expect(run(quiet)).toBeUndefined();
    }
});
