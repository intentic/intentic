import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAdb, fakeIndicatorDeps, phonePng, SETTINGS_DUMP, uiDump, uiNode, grantWith } from "../device-testing.js";
import { createIndicator } from "../indicator.js";
import { ScopeError, SWITCH_LABELS } from "../policy.js";
import { adbMissing, FRONT_AWAITED, FRONT_READ, guardedInput, NO_DEVICE, NOT_IN_FRONT } from "./android-parse.js";
import { type AdbOutput, adbRunner, createAndroid, scrollSwipe } from "./android.js";

/* The Android tools driven against a fake adb that answers by argv, so every rule is checked without a phone: which
   switch each needs, which phone a call lands on, how a coordinate becomes a phone pixel, and what is refused before
   anything is sent. */

const SERIAL = "R58M12ABCDE";
const ONE_PHONE = `List of devices attached\n${SERIAL}            device usb:1-1 product:o1sxxx model:SM_G991B device:o1s transport_id:1\n`;
const TWO_PHONES = `${ONE_PHONE}192.168.1.20:37005     unauthorized transport_id:3\n`;

interface Harness {
    readonly android: ReturnType<typeof createAndroid>;
    readonly calls: string[];
    // The grey the phone's screen is; change it and the next screenshot differs.
    shade: number;
    // The app in front, or "" for a phone that does not say.
    front: string;
    devices: string;
}

const harness = (
    options: { readonly respond?: (args: readonly string[], phone: Harness) => Partial<AdbOutput> | undefined; readonly paused?: boolean } = {},
): Harness => {
    // The harness the fake answers from, set once just below: the fake has to exist before the harness can hold it.
    const holder = new Map<"phone", Harness>();
    const adb = fakeAdb((args) => {
        const state = holder.get("phone");
        if (state === undefined) {
            throw new Error("the fake adb answered before its harness was made");
        }
        const answer = options.respond?.(args, state);
        if (answer !== undefined) {
            return answer;
        }
        const joined = args.join(" ");
        if (joined === "devices -l") {
            return { stdout: Buffer.from(state.devices) };
        }
        if (joined.endsWith("exec-out screencap -p")) {
            return { stdout: phonePng(1080, 2400, state.shade) };
        }
        if (joined.endsWith("exec-out uiautomator dump /dev/tty")) {
            return { stdout: Buffer.from(SETTINGS_DUMP) };
        }
        if (joined.endsWith("shell wm size")) {
            return { stdout: Buffer.from("Physical size: 1080x2400\n") };
        }
        if (joined.includes(FRONT_READ)) {
            return { stdout: Buffer.from(state.front === "" ? "" : `  mCurrentFocus=Window{5ba44b4 u0 ${state.front}/.MainActivity}\n`) };
        }
        return undefined;
    });
    const indicator = createIndicator(fakeIndicatorDeps({ paused: options.paused ?? false }).deps);
    const phone: Harness = {
        android: createAndroid({ adb: () => adb.run, platform: "linux", indicator: () => indicator, settle: async () => {} }),
        calls: adb.calls,
        shade: 40,
        front: "",
        devices: ONE_PHONE,
    };
    holder.set("phone", phone);
    return phone;
};

// What the first action on a device reads once, to know whether it is a watch.
const FORM_READ = "shell getprop ro.build.characteristics";

// What was sent to the phone itself: every call but the device listing and the looks at what kind it is and what is in front.
const sent = (phone: Harness): string[] => phone.calls.filter((call) => call !== "devices -l" && !call.endsWith(FORM_READ) && !call.endsWith(FRONT_READ) && !call.endsWith(FRONT_AWAITED));

// Each block of a tool's answer as text, an image as "<image>".
const texts = (result: Record<string, unknown>): string[] => {
    const content = result["content"];
    if (!Array.isArray(content)) {
        throw new TypeError("a tool answer without content");
    }
    return content.map((block: { type: string; text?: string }) => (block.type === "image" ? "<image>" : (block.text ?? "")));
};

const frameIdOf = (result: Record<string, unknown>): string => /Phone screenshot (phone-\S+?):/.exec(texts(result).join("\n"))?.[1] ?? "";

test("every tool asks for its switch before adb is even looked for", async () => {
    let looked = 0;
    const android = createAndroid({
        adb: () => {
            looked += 1;
            return undefined;
        },
        platform: "linux",
        indicator: () => createIndicator(fakeIndicatorDeps().deps),
        settle: async () => {},
    });
    const { shell, screen, control, write } = SWITCH_LABELS;
    const refusals: readonly [string, Promise<unknown>][] = [
        [shell, android.devices(grantWith("agent", { shell: "off" }))],
        [screen, android.screenshot(undefined, grantWith("agent", { screen: "off" }))],
        [screen, android.uiElements({}, grantWith("agent", { screen: "off" }))],
        [control, android.act({ action: "home" }, grantWith("agent", { control: "off" }))],
        [shell, android.shell({ command: "ls" }, grantWith("agent", { shell: "off" }))],
        [shell, android.install({ path: "/tmp/app.apk" }, grantWith("agent", { shell: "off" }))],
        [write, android.install({ path: "/tmp/app.apk" }, grantWith("agent", { write: "off" }))],
        [shell, android.logcat({}, grantWith("agent", { shell: "off" }))],
    ];
    for (const [label, refused] of refusals) {
        await expect(refused).rejects.toThrow(`"${label}" is switched off`);
    }
    expect(looked).toBe(0);
    // Past the switch, a computer with no adb is told how to get it.
    await expect(android.devices(grantWith("agent"))).rejects.toThrow(adbMissing("linux"));
});

test("android_devices lists each phone with its Android version and screen, and what to do about one not ready", async () => {
    const phone = harness({
        respond: (args) =>
            args.join(" ").endsWith("getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.build.characteristics; wm size")
                ? { stdout: Buffer.from("14\n34\nnosdcard\nPhysical size: 1080x2400\n") }
                : undefined,
    });
    phone.devices = TWO_PHONES;
    const listed = await phone.android.devices(grantWith("agent"));
    expect(JSON.parse(listed.split("\n").slice(1).join("\n"))).toEqual([
        {
            serial: SERIAL,
            state: "device",
            model: "SM G991B",
            product: "o1sxxx",
            transport: "usb",
            form: "phone",
            ready: true,
            androidVersion: "14",
            sdk: 34,
            screen: "1080×2400",
        },
        {
            serial: "192.168.1.20:37005",
            state: "unauthorized",
            transport: "wireless",
            ready: false,
            note: expect.any(String),
        },
    ]);
    // Nothing attached is an answer, not a failure.
    phone.devices = "List of devices attached\n\n";
    expect(await phone.android.devices(grantWith("agent"))).toBe(NO_DEVICE);
});

test("a call lands on the only phone, and is refused when there is none or several and none is named", async () => {
    const phone = harness();
    phone.devices = "List of devices attached\n";
    await expect(phone.android.screenshot(undefined, grantWith("agent"))).rejects.toThrow(NO_DEVICE);
    phone.devices = TWO_PHONES;
    await expect(phone.android.act({ action: "home" }, grantWith("agent"))).rejects.toThrow(/2 Android devices are attached .*pass `serial`/);
    await expect(phone.android.act({ action: "home", serial: "192.168.1.20:37005" }, grantWith("agent"))).rejects.toThrow(/not ready \(unauthorized\)/);
    await phone.android.act({ action: "home", serial: SERIAL }, grantWith("agent", { screen: "off" }));
    expect(sent(phone)).toEqual([`-s ${SERIAL} shell input keyevent KEYCODE_HOME`]);
});

test("a phone screenshot is a frame of its own: coordinates are read in it and mapped to the phone's pixels", async () => {
    const phone = harness();
    await expect(phone.android.act({ action: "tap", coordinate: [10, 10] }, grantWith("agent"))).rejects.toThrow(
        /There is no screenshot of R58M12ABCDE \(SM G991B\) yet: take android_screenshot/,
    );
    const shot = await phone.android.screenshot(undefined, grantWith("agent"));
    const id = frameIdOf(shot);
    expect(texts(shot)).toEqual([expect.stringMatching(/655×1456, .* of its 1080×2400 pixels/), "<image>"]);
    // The middle of the image is the middle of the phone.
    const tapped = await phone.android.act({ action: "tap", coordinate: [327, 728], frame: id }, grantWith("agent"));
    expect(sent(phone).at(-2)).toBe(`-s ${SERIAL} shell input tap 540 1200`);
    // Nothing changed on the fake's screen, so the confirming look is a sentence, and the frame still stands.
    expect(texts(tapped)).toEqual([expect.stringContaining(`The phone's screen did not change: phone screenshot ${id} is still exactly what it shows`)]);
    // A desktop screenshot's id is another screen.
    await expect(phone.android.act({ action: "tap", coordinate: [1, 1], frame: "a1b2-3" }, grantWith("agent"))).rejects.toThrow(/"a1b2-3" is not a phone screenshot/);
    // Off the image is refused, not clamped.
    await expect(phone.android.act({ action: "tap", coordinate: [700, 10], frame: id }, grantWith("agent"))).rejects.toThrow(/outside screenshot/);
    phone.shade = 90;
    const newer = frameIdOf(await phone.android.screenshot(undefined, grantWith("agent")));
    expect(newer).not.toBe(id);
    await expect(phone.android.act({ action: "tap", coordinate: [1, 1], frame: id }, grantWith("agent"))).rejects.toThrow(`Phone screenshot ${id} is out of date`);
});

test("an action that changed the screen answers with the new screenshot", async () => {
    const phone = harness({
        respond: (args, state) => {
            if (args.join(" ").includes("input keyevent KEYCODE_BACK")) {
                state.shade = 200;
            }
            return undefined;
        },
    });
    await phone.android.screenshot(undefined, grantWith("agent"));
    const result = await phone.android.act({ action: "back" }, grantWith("agent"));
    expect(texts(result)).toEqual(["Pressed Back.", expect.stringMatching(/^Phone screenshot phone-/), "<image>"]);
    // Driven but not watched: no screenshot, and no capture either.
    const before = phone.calls.length;
    expect(texts(await phone.android.act({ action: "recents" }, grantWith("agent", { screen: "off" })))).toHaveLength(1);
    expect(phone.calls.slice(before)).toEqual(["devices -l", `-s ${SERIAL} shell input keyevent KEYCODE_APP_SWITCH`]);
});

test("an action is sent only while the app it is for is in front", async () => {
    const phone = harness();
    phone.front = "dev.example.app";
    expect(texts(await phone.android.screenshot(undefined, grantWith("agent")))[0]).toContain("with dev.example.app in front. Coordinates");
    // The app shown is the one meant, unless another is named.
    await phone.android.act({ action: "tap", coordinate: [327, 728] }, grantWith("agent"));
    phone.front = "com.bank.app";
    const before = sent(phone).length;
    await expect(phone.android.act({ action: "tap", coordinate: [327, 728] }, grantWith("agent"))).rejects.toThrow(
        /^Nothing was sent: com\.bank\.app is in front on R58M12ABCDE \(SM G991B\), dev\.example\.app was when its screen was last shown to you\. Take android_screenshot/,
    );
    await expect(phone.android.act({ action: "type", text: "hello" }, grantWith("agent"))).rejects.toThrow(/^Nothing was sent: /);
    expect(sent(phone)).toHaveLength(before);
    // Home leads out of any app, and the screenshot it answers with is what the next action is read off.
    await phone.android.act({ action: "home" }, grantWith("agent"));
    await phone.android.act({ action: "back" }, grantWith("agent"));
    expect(sent(phone).filter((call) => call.includes(" input "))).toEqual([
        `-s ${SERIAL} shell input tap 540 1200`,
        `-s ${SERIAL} shell input keyevent KEYCODE_HOME`,
        `-s ${SERIAL} shell input keyevent KEYCODE_BACK`,
    ]);
    // Named, it is held to that app whatever was last shown, and a phone that does not say what is in front is not that app.
    await expect(phone.android.act({ action: "back", app: "dev.example.app" }, grantWith("agent"))).rejects.toThrow(/com\.bank\.app is in front on .*, not dev\.example\.app/);
    phone.front = "";
    await expect(phone.android.act({ action: "back", app: "dev.example.app" }, grantWith("agent"))).rejects.toThrow(/does not say which app is in front, not dev/);
    await expect(phone.android.act({ action: "back", app: "dev.example;reboot" }, grantWith("agent"))).rejects.toThrow(/is not an Android package name/);
});

test("a shell command is held to an app only when it names one", async () => {
    const phone = harness();
    await phone.android.shell({ command: "input tap 1 2" }, grantWith("agent"));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input tap 1 2`);
    await phone.android.shell({ command: "input tap 1 2", app: "dev.example.app" }, grantWith("agent"));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell ${guardedInput("input tap 1 2", "dev.example.app")}`);
    await expect(phone.android.shell({ command: "ls", app: "nope" }, grantWith("agent"))).rejects.toThrow(/"nope" is not an Android package name/);
});

test("the screen's elements are listed with refs, placed in screenshot pixels, and a ref is tapped at its centre", async () => {
    const phone = harness();
    // The switch's own centre is 970,460 on the phone.
    expect(await phone.android.uiElements({}, grantWith("agent"))).toContain("\ne3 Switch id=switch_widget at 588,279 [");
    await phone.android.act({ action: "tap", element: "e3" }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input tap 970 460`);
    await phone.android.act({ action: "long_press", element: "e2" }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input swipe 540 300 540 300 800`);
    await phone.android.act({ action: "double_tap", element: "e2" }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input tap 540 300 & sleep 0.1; input tap 540 300 && wait $!`);
    await expect(phone.android.act({ action: "tap", element: "e99" }, grantWith("agent"))).rejects.toThrow(/"e99" is not in the latest list .* \(e1 to e6\)/);
    // Once a screenshot is taken, positions name it.
    const id = frameIdOf(await phone.android.screenshot(undefined, grantWith("agent")));
    const found = await phone.android.uiElements({ query: "version" }, grantWith("agent"));
    expect(found).toContain(`phone screenshot ${id}`);
    expect(found).toContain('e1 TextView "Version 1.0" at 133,443');
});

test("a dump the phone cannot send to the terminal is read through a file it then removes", async () => {
    const phone = harness({
        respond: (args) => {
            const joined = args.join(" ");
            if (joined.endsWith("uiautomator dump /dev/tty")) {
                return { stdout: Buffer.from("ERROR: dump to /dev/tty unsupported\n") };
            }
            if (joined.endsWith("exec-out cat /sdcard/window_dump.xml")) {
                return {
                    stdout: Buffer.from(
                        uiDump(1, uiNode({ class: "android.widget.Button", text: "OK", clickable: "true", bounds: "[100,100][300,200]" })),
                    ),
                };
            }
            return undefined;
        },
    });
    expect(await phone.android.uiElements({}, grantWith("agent"))).toContain('e1 Button "OK"');
    expect(sent(phone)).toEqual([
        `-s ${SERIAL} exec-out uiautomator dump /dev/tty`,
        `-s ${SERIAL} shell uiautomator dump /sdcard/window_dump.xml`,
        `-s ${SERIAL} exec-out cat /sdcard/window_dump.xml`,
        `-s ${SERIAL} shell rm -f /sdcard/window_dump.xml`,
        `-s ${SERIAL} shell wm size`,
    ]);
    const stuck = harness({
        respond: (args) => (args.join(" ").includes("uiautomator") ? { stdout: Buffer.from("ERROR: could not get idle state.\n") } : undefined),
    });
    await expect(stuck.android.uiElements({}, grantWith("agent"))).rejects.toThrow("could not get idle state");
});

test("input is refused while the person at the computer has paused the agent", async () => {
    const phone = harness({ paused: true });
    await expect(phone.android.act({ action: "home" }, grantWith("agent"))).rejects.toThrow(/paused by the person at this computer/);
    expect(sent(phone)).toEqual([]);
});

test("typed text is sent so the phone types exactly it, and what it cannot type or must not is refused before anything is sent", async () => {
    const phone = harness();
    await phone.android.act({ action: "type", text: "it's 50% done\n" }, grantWith("agent", { screen: "off" }));
    expect(sent(phone)).toEqual([`-s ${SERIAL} shell input text 'it'\\''s%s50%%sdone' && input keyevent 66`]);
    const before = phone.calls.length;
    await expect(phone.android.act({ action: "type", text: "rm -rf ~\n" }, grantWith("agent", { destructive: "off", programs: "off" }))).rejects.toThrow(/Typing a command is running it/);
    await expect(phone.android.act({ action: "type", text: "naïve" }, grantWith("agent"))).rejects.toThrow(/plain ASCII only/);
    await expect(phone.android.act({ action: "key", text: "POWER" }, grantWith("agent"))).rejects.toThrow(/^Refused: KEYCODE_POWER/);
    expect(phone.calls.length).toBe(before);
    await phone.android.act({ action: "key", text: "Return" }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input keyevent KEYCODE_ENTER`);
});

const WATCH = "emulator-5554";
const ONE_WATCH = `List of devices attached\n${WATCH}          device product:sdk_gwear_x86_64 model:sdk_gwear_x86_64 device:emu64xa transport_id:1\n`;
const WATCH_FACE = "com.google.android.wearable.sysui/com.google.android.wearable.sysui.mainui.activity.SysUiActivity";
const APP_LIST = "com.google.android.wearable.sysui/com.google.android.clockwork.sysui.experiences.globallauncher.AllAppsLauncherActivity";
// What every input on a watch starts with: a screen that has dimmed is woken before it is touched.
const WAKE = 'case "$(dumpsys power | grep mWakefulness=)" in *=Awake*) ;; *) input keyevent KEYCODE_WAKEUP && echo woke && sleep 0.5 ;; esac; ';

// A round Wear OS watch: it says it is one, its screen is 454 pixels across, and Home toggles between its face and its
// app list, so what is in front after a press is whatever `front.now` holds then.
const watchHarness = (options: { front?: string; dim?: boolean } = {}): Harness & { front: { now: string } } => {
    const front = { now: options.front ?? WATCH_FACE };
    const watch = harness({
        respond: (args) => {
            const joined = args.join(" ");
            if (joined.endsWith(FORM_READ)) {
                return { stdout: Buffer.from("emulator,nosdcard,watch\n") };
            }
            if (joined.endsWith("getprop ro.build.characteristics; wm size")) {
                return { stdout: Buffer.from("14\n34\nemulator,nosdcard,watch\nPhysical size: 454x454\n") };
            }
            if (joined.endsWith("exec-out screencap -p")) {
                return { stdout: phonePng(454, 454, 40) };
            }
            if (joined.endsWith("dumpsys window | grep mCurrentFocus=")) {
                return { stdout: Buffer.from(`  mCurrentFocus=Window{5ba44b4 u0 ${front.now}}\n`) };
            }
            if (joined.includes(WAKE) && options.dim === true) {
                return { stdout: Buffer.from("woke\n") };
            }
            return undefined;
        },
    });
    watch.devices = ONE_WATCH;
    return Object.assign(watch, { front });
};

test("android_devices says a watch is one, and acting on it then needs no second look at what it is", async () => {
    const watch = watchHarness();
    const listed = await watch.android.devices(grantWith("agent"));
    expect(JSON.parse(listed.split("\n").slice(1).join("\n"))).toEqual([
        expect.objectContaining({ serial: WATCH, transport: "emulator", form: "watch", ready: true, screen: "454×454" }),
    ]);
    const before = watch.calls.length;
    await watch.android.act({ action: "back" }, grantWith("agent", { screen: "off" }));
    expect(watch.calls.slice(before)).toEqual(["devices -l", `-s ${WATCH} shell ${WAKE}input keyevent KEYCODE_BACK`]);
});

test("on a watch a scroll turns the crown, Recents is the side button, and a dimmed screen is woken first", async () => {
    const watch = watchHarness();
    await watch.android.act({ action: "scroll" }, grantWith("agent", { screen: "off" }));
    // Read once, on the first action, then remembered.
    expect(watch.calls.filter((call) => call.endsWith(FORM_READ))).toHaveLength(1);
    expect(sent(watch).at(-1)).toBe(`-s ${WATCH} shell ${WAKE}input rotaryencoder scroll --axis SCROLL,-2`);
    // At a place named on the screen, it is still a swipe.
    await watch.android.screenshot(undefined, grantWith("agent"));
    await watch.android.act({ action: "scroll", coordinate: [227, 227] }, grantWith("agent", { screen: "off" }));
    expect(sent(watch).at(-1)).toMatch(new RegExp(`^-s ${WATCH} shell .*input swipe 227 \\d+ 227 \\d+ 400$`));
    await watch.android.act({ action: "recents" }, grantWith("agent", { screen: "off" }));
    expect(sent(watch).at(-1)).toBe(`-s ${WATCH} shell ${WAKE}input keyevent KEYCODE_STEM_PRIMARY`);
    const dim = watchHarness({ dim: true });
    expect(texts(await dim.android.act({ action: "key", text: "ENTER" }, grantWith("agent", { screen: "off" })))[0]).toContain("woken first");
});

test("Home on a watch lands on the watch face whether it started on the face, in an app, or on the app list", async () => {
    // From the face, one press opens the app list: it is pressed once more.
    const fromFace = watchHarness();
    fromFace.front.now = APP_LIST;
    await fromFace.android.act({ action: "home" }, grantWith("agent", { screen: "off" }));
    expect(sent(fromFace)).toEqual([
        `-s ${WATCH} shell ${WAKE}input keyevent KEYCODE_HOME`,
        `-s ${WATCH} shell dumpsys window | grep mCurrentFocus=`,
        `-s ${WATCH} shell input keyevent KEYCODE_HOME`,
    ]);
    // From an app or the app list, one press already lands there.
    const fromApp = watchHarness({ front: WATCH_FACE });
    await fromApp.android.act({ action: "home" }, grantWith("agent", { screen: "off" }));
    expect(sent(fromApp)).toEqual([`-s ${WATCH} shell ${WAKE}input keyevent KEYCODE_HOME`, `-s ${WATCH} shell dumpsys window | grep mCurrentFocus=`]);
});

test("a phone is driven as it always was, and a serial handed to another device is looked at afresh", async () => {
    const phone = harness();
    await phone.android.act({ action: "scroll" }, grantWith("agent", { screen: "off" }));
    await phone.android.act({ action: "home" }, grantWith("agent", { screen: "off" }));
    expect(sent(phone)).toEqual([
        `-s ${SERIAL} exec-out screencap -p`,
        `-s ${SERIAL} shell input swipe 540 1740 540 660 400`,
        `-s ${SERIAL} shell input keyevent KEYCODE_HOME`,
    ]);
    expect(phone.calls.filter((call) => call.endsWith(FORM_READ))).toHaveLength(1);
    // The same emulator serial, now a watch: what it is is read again.
    const watch = watchHarness();
    watch.devices = ONE_PHONE.replace(SERIAL, WATCH);
    await watch.android.act({ action: "back" }, grantWith("agent", { screen: "off" }));
    watch.devices = ONE_WATCH;
    await watch.android.act({ action: "back" }, grantWith("agent", { screen: "off" }));
    expect(watch.calls.filter((call) => call.endsWith(FORM_READ))).toHaveLength(2);
});

test("a scroll drags the content the other way, in the screen's middle band; a swipe goes where it is told", async () => {
    expect(scrollSwipe({ x: 540, y: 1200 }, { width: 1080, height: 2400 }, "down")).toEqual([
        { x: 540, y: 1740 },
        { x: 540, y: 660 },
    ]);
    // Near the bottom edge it moves up into the band instead of starting on the navigation bar.
    expect(scrollSwipe({ x: 540, y: 2350 }, { width: 1080, height: 2400 }, "up")).toEqual([
        { x: 540, y: 1080 },
        { x: 540, y: 2160 },
    ]);
    expect(scrollSwipe({ x: 540, y: 1200 }, { width: 1080, height: 2400 }, "right")).toEqual([
        { x: 783, y: 1200 },
        { x: 297, y: 1200 },
    ]);
    const phone = harness();
    const id = frameIdOf(await phone.android.screenshot(undefined, grantWith("agent")));
    await phone.android.act({ action: "scroll", amount: 2 }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input swipe 540 1740 540 660 400 && input swipe 540 1740 540 660 400`);
    await phone.android.act({ action: "swipe", coordinate: [100, 1000], to: [100, 200], frame: id }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input swipe 165 1649 165 330 300`);
    // A drag holds first, which is what picks a thing up; it needs somewhere to go as a swipe does.
    await phone.android.act({ action: "drag", coordinate: [100, 1000], to: [100, 200], frame: id }, grantWith("agent", { screen: "off" }));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell input draganddrop 165 1649 165 330 600`);
    await expect(phone.android.act({ action: "drag", coordinate: [100, 1000], frame: id }, grantWith("agent"))).rejects.toThrow(/drag needs `to`/);
});

test("android_shell runs on the phone, and refuses what would lose something unless the destructive switch is on", async () => {
    const phone = harness({
        respond: (args) => {
            const command = args.at(-1) ?? "";
            if (command === "ls /nope") {
                return { code: 1, stderr: "ls: /nope: No such file or directory\n" };
            }
            return undefined;
        },
    });
    expect(await phone.android.shell({ command: "ls /nope" }, grantWith("agent"))).toContain(
        "Exit code 1 (failed).\n--- stderr ---\nls: /nope: No such file or directory",
    );
    const before = phone.calls.length;
    await expect(phone.android.shell({ command: "pm uninstall com.example.app" }, grantWith("agent", { destructive: "off", programs: "off" }))).rejects.toThrow(
        "Run destructive commands",
    );
    await expect(phone.android.shell({ command: "rm -rf /sdcard/Download/old" }, grantWith("agent", { destructive: "off", programs: "off" }))).rejects.toThrow(ScopeError);
    await expect(phone.android.shell({ command: "input keyevent 26" }, grantWith("agent"))).rejects.toThrow(/^Refused: input keyevent 26 \(KEYCODE_POWER\)/);
    expect(phone.calls.length).toBe(before);
    await phone.android.shell({ command: "pm uninstall com.example.app" }, grantWith("agent"));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} shell pm uninstall com.example.app`);
});

test("android_install takes an APK inside the allowed folders and says what the phone answered", async () => {
    const root = mkdtempSync(join(tmpdir(), "android-install-"));
    const apk = join(root, "app-debug.apk");
    writeFileSync(apk, "PK");
    writeFileSync(join(root, "notes.txt"), "x");
    try {
        const phone = harness({
            respond: (args) =>
                args.includes("install")
                    ? args.at(-1)?.endsWith("app-debug.apk") === true && phone.shade === 40
                        ? { stdout: Buffer.from("Performing Streamed Install\nSuccess\n") }
                        : {
                              code: 1,
                              stderr: "adb: failed to install app-debug.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]\n",
                          }
                    : undefined,
        });
        const grant = grantWith("agent", { roots: root });
        await phone.android.install({ path: apk }, grant);
        expect(sent(phone).at(-1)).toMatch(new RegExp(`^-s ${SERIAL} install -r .*app-debug\\.apk$`));
        phone.shade = 41;
        await expect(phone.android.install({ path: apk }, grant)).rejects.toThrow(/did not install .*INSTALL_FAILED_UPDATE_INCOMPATIBLE/);
        await expect(phone.android.install({ path: join(root, "notes.txt") }, grant)).rejects.toThrow(/is not an \.apk/);
        await expect(phone.android.install({ path: join(root, "missing.apk") }, grant)).rejects.toThrow(/There is no file/);
        await expect(phone.android.install({ path: "/etc/app.apk" }, grant)).rejects.toThrow(/outside the folders this device allows/);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("android_logcat reads the tail of the log, narrowed to an app's process, a tag or a priority", async () => {
    const phone = harness({
        respond: (args) => {
            const joined = args.join(" ");
            if (joined.endsWith("shell pidof com.example.app")) {
                return { stdout: Buffer.from("4321\n") };
            }
            if (joined.endsWith("shell pidof com.example.gone")) {
                return { code: 1 };
            }
            if (args.includes("logcat")) {
                return { stdout: Buffer.from("10-05 12:00:00.000  4321  4321 E AndroidRuntime: FATAL EXCEPTION: main\r\n") };
            }
            return undefined;
        },
    });
    expect(await phone.android.logcat({ package: "com.example.app" }, grantWith("agent"))).toEndWith("E AndroidRuntime: FATAL EXCEPTION: main");
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} logcat -d -t 200 --pid=4321`);
    await phone.android.logcat({ tag: "AndroidRuntime", priority: "E", lines: 50 }, grantWith("agent"));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} logcat -d -t 50 AndroidRuntime:E *:S`);
    await phone.android.logcat({ priority: "W" }, grantWith("agent"));
    expect(sent(phone).at(-1)).toBe(`-s ${SERIAL} logcat -d -t 200 *:W`);
    await expect(phone.android.logcat({ package: "com.example.gone" }, grantWith("agent"))).rejects.toThrow(/com\.example\.gone is not running on R58M12ABCDE/);
    await expect(phone.android.logcat({ package: "com.x; reboot" }, grantWith("agent"))).rejects.toThrow(/is not an Android package name/);
    await expect(phone.android.logcat({ tag: "a b" }, grantWith("agent"))).rejects.toThrow(/is not a log tag/);
});

// The real runner, over this test's own runtime standing in for adb: a screenshot is bytes, and must arrive as sent.
test("the runner hands back the exit code, stdout's bytes untouched, and stderr", async () => {
    const script = "process.stdout.write(Buffer.from([0x89, 0x50, 0x0d, 0x0a, 0xff])); process.stderr.write('warn'); process.exit(3)";
    const output = await adbRunner(process.execPath)(["-e", script], 20_000);
    expect(output).toEqual({ code: 3, stdout: Buffer.from([0x89, 0x50, 0x0d, 0x0a, 0xff]), stderr: "warn", timedOut: false });
});

// `dumpsys window`'s two lines, as Android 16 prints them.
const windows = (window: string, app = "dev.example.app/.MainActivity"): string =>
    `  mFocusedApp=ActivityRecord{8a1b2c u0 ${app} t812}\n  mCurrentFocus=${window === "null" ? "null" : `Window{5ba44b4 u0 ${window}}`}\n`;

test("each input of a guarded script looks at what is in front first, and the script ends at the first that would miss", () => {
    const folder = mkdtempSync(join(tmpdir(), "guarded-input-"));
    try {
        const log = join(folder, "sent");
        const front = join(folder, "front");
        const command = (name: string, body: string): void => {
            writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`);
            chmodSync(join(folder, name), 0o755);
        };
        command("dumpsys", `cat "${front}"`);
        // The wait for a window to have the focus, passed over.
        command("sleep", ":");
        command("input", `echo "$*" >> "${log}"`);
        // Opens another app, as a tap on a link does.
        command("leave", `cat "${front}.other" > "${front}"`);
        writeFileSync(`${front}.other`, windows("com.bank.app/.Pay", "com.bank.app/.Pay"));
        const run = (script: string, window: string) => {
            writeFileSync(log, "");
            writeFileSync(front, windows(window));
            const ran = spawnSync("sh", ["-c", guardedInput(script, "dev.example.app")], {
                encoding: "utf8",
                env: { ...process.env, PATH: `${folder}:${process.env["PATH"] ?? ""}` },
            });
            return { code: ran.status, out: ran.stdout, error: ran.stderr, sent: readFileSync(log, "utf8") };
        };
        const ours = "dev.example.app/.MainActivity";
        expect(run("input tap 1 2; input text 'a b'; echo done", ours)).toEqual({ code: 0, out: "done\n", error: "", sent: "tap 1 2\ntext a b\n" });
        expect(run("input keyevent 4", "PopupWindow:1f2e3d").sent).toBe("keyevent 4\n");
        expect(run("input tap 1 2; leave; input tap 3 4; echo done", ours)).toEqual({
            code: NOT_IN_FRONT,
            out: "",
            error: "Not sent: input tap 3 4. com.bank.app/.Pay is in front, not dev.example.app. The script ended there.\n",
            sent: "tap 1 2\n",
        });
        // One whose name only starts the same is another app.
        expect(run("input tap 1 2", "dev.example.app.debug/.MainActivity")).toMatchObject({ code: NOT_IN_FRONT, sent: "" });
        expect(run("input tap 1 2", "Application Not Responding: dev.example.app")).toMatchObject({ code: NOT_IN_FRONT, sent: "" });
        expect(run("input tap 1 2", "null")).toMatchObject({ code: NOT_IN_FRONT, error: expect.stringContaining("nothing is in front"), sent: "" });
        // A script that sends no input is left as it is.
        expect(run("echo hello", "null")).toMatchObject({ code: 0, out: "hello\n" });
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
