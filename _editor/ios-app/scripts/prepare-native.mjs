#!/usr/bin/env node
// Post-processes a freshly generated iOS project (`cap add ios`) into a store-buildable shape: wires APNs
// registration into AppDelegate (the Capacitor template doesn't), the entitlements into only the App target, and what
// a call needs into Info.plist. Every edit asserts its anchor and fails loudly if the generated template's shape has
// moved.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";

const APP_DELEGATE = "ios/App/App/AppDelegate.swift";
const PBXPROJ = "ios/App/App.xcodeproj/project.pbxproj";
const ENTITLEMENTS_SOURCE = "native/App.entitlements";
const ENTITLEMENTS_TARGET = "ios/App/App/App.entitlements";
const INFO_PLIST = "ios/App/App/Info.plist";

// Verbatim from @capacitor/push-notifications' README, indented into the class body.
const REGISTRATION = `    // Added by scripts/prepare-native.mjs: @capacitor/push-notifications' documented iOS step, which the
    // Capacitor template leaves to the app. The plugin observes these two notifications and resolves its
    // \`registration\` / \`registrationError\` events from them.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
`;

// What a call in the page needs of iOS (2026-12-27). iOS ends an app that reaches for the microphone or the camera without
// saying why, so both sentences are said, which it shows as it asks. The `audio` background mode is what lets a call go on
// with the screen off or another app in front: without it iOS suspends the app, and the page with it.
const CALLS = {
    NSMicrophoneUsageDescription: `<string>The microphone carries your voice in calls, and writes down what you say to your agents.</string>`,
    NSCameraUsageDescription: `<string>The camera shows you in video calls, and takes the photos you attach.</string>`,
    UIBackgroundModes: `<array>\n\t\t<string>audio</string>\n\t</array>`,
};

// Push wiring anchors on the class's one unindented closing brace; more than one means the template changed.
const delegate = readFileSync(APP_DELEGATE, "utf8");
if (delegate.includes("capacitorDidRegisterForRemoteNotifications")) {
    console.log("push wiring already present; leaving the AppDelegate alone");
} else {
    const classEnds = delegate.match(/^\}$/gm) ?? [];
    if (classEnds.length !== 1) {
        console.error(
            `${APP_DELEGATE}: expected exactly one top-level closing brace to insert before, found ${classEnds.length}, ` +
                `the generated template's shape changed; re-derive the anchor, or this app can never obtain a device token.`,
        );
        process.exit(1);
    }
    writeFileSync(APP_DELEGATE, delegate.replace(/^\}$/m, `${REGISTRATION}}`));
}

// Entitlements go into exactly the App target's Debug and Release configs, never more.
copyFileSync(ENTITLEMENTS_SOURCE, ENTITLEMENTS_TARGET);
const project = readFileSync(PBXPROJ, "utf8");
const marker = /^(\s*)PRODUCT_BUNDLE_IDENTIFIER = /gm;
const alreadyWired = project.includes("CODE_SIGN_ENTITLEMENTS");
const wired = alreadyWired ? project : project.replace(marker, (line, indent) => `${indent}CODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n${line}`);
const insertions = alreadyWired ? 2 : (wired.match(/CODE_SIGN_ENTITLEMENTS/g) ?? []).length;
if (insertions !== 2) {
    console.error(
        `${PBXPROJ}: expected to wire the entitlements into exactly 2 build configurations, found ${insertions}, ` +
            `the generated project's shape changed; re-derive the anchor this script inserts at.`,
    );
    process.exit(1);
}
writeFileSync(PBXPROJ, wired);

// The keys go before the property list's own closing tags, the only place in it where those two stand one after the other.
// Either all of them are this script's, from an earlier run, or none is there: a template that begins to bring one of its
// own would give the file the key twice, and iOS reads whichever it likes.
const info = readFileSync(INFO_PLIST, "utf8");
const entries = Object.entries(CALLS).map(([key, value]) => `\t<key>${key}</key>\n\t${value}\n`);
if (entries.every((entry) => info.includes(entry))) {
    console.log("call keys already present; leaving Info.plist alone");
} else {
    const present = Object.keys(CALLS).filter((key) => info.includes(`<key>${key}</key>`));
    const ends = info.match(/^<\/dict>\n<\/plist>/gm) ?? [];
    if (present.length > 0 || ends.length !== 1) {
        console.error(
            `${INFO_PLIST}: expected none of the call keys and one closing </dict></plist> to insert before, found ` +
                `${present.join(", ") || "no keys"} and ${ends.length}, the generated template's shape changed; re-derive the ` +
                `anchor, or a call ends the app as it asks for the microphone.`,
        );
        process.exit(1);
    }
    writeFileSync(INFO_PLIST, info.replace(/^<\/dict>\n<\/plist>/m, `${entries.join("")}</dict>\n</plist>`));
}
console.log("push registration wired into the AppDelegate; entitlements wired into the App target; calls into Info.plist");
