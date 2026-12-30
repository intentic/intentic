import type { CapabilityField } from "@intentic/extension-manifest";

// Permission switches every device tile carries; shared so platforms can't drift into different defaults.
export const HOST_SCOPE_FIELDS: readonly CapabilityField[] = [
    {
        key: "shell",
        label: "Run commands",
        default: "on",
        boolean: true,
    },
    {
        key: "write",
        label: "Create and change files",
        default: "off",
        boolean: true,
    },
    {
        key: "screen",
        label: "See the screen",
        default: "on",
        boolean: true,
    },
    {
        key: "control",
        label: "Use the mouse and keyboard",
        default: "off",
        boolean: true,
    },
    {
        key: "sandboxes",
        label: "Manage sandboxes on this device",
        default: "off",
        boolean: true,
        hint: "Start, stop, update and remove this machine's Intentic sandboxes. Removing one deletes its files and its history: nothing undoes it.",
    },
    {
        key: "destructive",
        label: "Run destructive commands",
        default: "off",
        boolean: true,
        hint: "Deleting folders recursively, formatting a disk, removing a Docker volume. Everything else it may run stays allowed.",
    },
    {
        key: "admin",
        label: "Run commands as administrator",
        default: "off",
        boolean: true,
        hint: "Windows: a command an agent asks to run as administrator runs with no UAC prompt on this computer. Whether each one asks you first is the guardrails' answer, set on this card once it is connected. Needs Remote access's lock screen and admin prompts service here.",
    },
    {
        key: "programs",
        label: "Run programs this sandbox sends",
        default: "off",
        boolean: true,
        hint: "A program built in the sandbox (a Windows .exe, an app folder) is copied to this computer and started, watched and stopped by the agent. It runs as you, with your files and network.",
    },
    // (2026-12-01) Agents hearing the computer's sound, captured there by intentic-remoted only while the sandbox reads it.
    {
        key: "hearOutput",
        label: "Hear what this computer plays",
        default: "off",
        boolean: true,
        hint: "This sandbox hears the computer's sound (a call, a video, one program alone) to transcribe or process it. Captured only while an agent listens; the computer shows it is listening, and each session is in Security & changes.",
    },
    {
        key: "hearMic",
        label: "Hear its microphone",
        default: "off",
        boolean: true,
        hint: "This sandbox hears this computer's microphone, the room it is in. Captured only while an agent listens; the computer shows it is listening, and each session is in Security & changes.",
    },
    // (2026-12-02) Agents seeing through the computer's cameras and changing their controls (zoom, focus, exposure), opened
    // there by intentic-remoted only while the sandbox reads a stream or a snapshot.
    {
        key: "seeCamera",
        label: "See through its cameras",
        default: "off",
        boolean: true,
        hint: "This sandbox sees through this computer's cameras (a snapshot, a live stream) and may change their zoom, focus and exposure. A camera is on only while an agent reads it; the computer shows it is watching, its light is on, and each session is in Security & changes.",
    },
    // (2026-11-20) People's remote access, served by intentic-remoted on the computer: switches of their own, apart from
    // the agents' above, since what an agent may do and what a person at another screen may do are different grants.
    {
        key: "remoteView",
        label: "Let people see the screen",
        default: "off",
        boolean: true,
        hint: "A person in this sandbox's editor, never an agent, watches this computer's screen live.",
    },
    {
        key: "remoteControl",
        label: "Let people use the mouse and keyboard",
        default: "off",
        boolean: true,
        hint: "From that view, a person moves the mouse and types on this computer. On Windows a notice says so, and Ctrl+Alt+Shift+P there pauses them.",
    },
    {
        key: "remoteTerminal",
        label: "Let people open terminals",
        default: "off",
        boolean: true,
        hint: "A person in this sandbox's editor opens a shell on this computer, running as you.",
    },
    {
        key: "roots",
        label: "Folders it may touch",
        optional: true,
        multiline: true,
        placeholder: "One folder per line. Leave empty for your home folder.",
    },
];

// Permission switches every phone tile carries. What Android itself must also allow (the accessibility service, the
// notification listener, a screen capture) is the person's to switch on in the app on the phone; these are the
// sandbox's half.
export const PHONE_SCOPE_FIELDS: readonly CapabilityField[] = [
    {
        key: "screen",
        label: "See the screen",
        default: "on",
        boolean: true,
    },
    {
        key: "control",
        label: "Tap, swipe and type",
        default: "off",
        boolean: true,
        hint: "Works in the apps you allow on the phone, through the app's accessibility service. The app from Google Play cannot do this.",
    },
    {
        key: "files",
        label: "Read the folders you pick",
        default: "on",
        boolean: true,
    },
    {
        key: "write",
        label: "Change files in those folders",
        default: "off",
        boolean: true,
    },
    {
        key: "notifications",
        label: "Read notifications",
        default: "off",
        boolean: true,
        hint: "Every app's notifications, including one-time codes and messages.",
    },
    {
        key: "apps",
        label: "Open apps and links",
        default: "on",
        boolean: true,
    },
    {
        key: "debug",
        label: "Install and debug apps",
        default: "off",
        boolean: true,
        hint: "Apps your agent builds, and no others. You also set it up in the app on the phone. The app from Google Play cannot do this.",
    },
    {
        key: "destructive",
        label: "Destructive actions",
        default: "off",
        boolean: true,
        hint: "Typing a destructive command, and acting in an app you marked sensitive on the phone.",
    },
    // A person's live view of the phone in the editor (schemas/phone.ts), under the names a computer's switches have.
    {
        key: "remoteView",
        label: "Let people see the screen",
        default: "off",
        boolean: true,
        hint: "A person in this sandbox's editor, never an agent, watches this phone's screen live. A notice on the phone says so.",
    },
    {
        key: "remoteControl",
        label: "Let people tap and type",
        default: "off",
        boolean: true,
        hint: "From that view, a person uses this phone. The app from Google Play cannot do this.",
    },
    {
        key: "confirm",
        label: "Ask on the phone first",
        default: "sensitive",
        options: [
            { value: "sensitive", label: "For passwords, payments and deleting" },
            { value: "always", label: "For every action" },
            { value: "never", label: "Never" },
        ],
    },
];

// Permission switches every browser tile carries, named as the extension's refusals name them (sandbox-contract
// schemas/webext.ts SWITCHES), which send the reader to this card. Which sites it may touch is the browser's own
// permission, granted in the extension; these are the sandbox's half.
// (2026-12-23) Missing until now: the refusals named switches no card drew, and `--set scripts=on` had no field to change.
export const WEBEXT_SCOPE_FIELDS: readonly CapabilityField[] = [
    {
        key: "read",
        label: "Read the page",
        default: "on",
        boolean: true,
    },
    {
        key: "act",
        label: "Click and type",
        default: "on",
        boolean: true,
    },
    {
        key: "screenshot",
        label: "Take screenshots",
        default: "off",
        boolean: true,
        hint: "Whatever the agent's tab shows, frames from sites you did not allow included.",
    },
    {
        key: "cookies",
        label: "Hand sessions to the sandbox",
        default: "off",
        boolean: true,
        hint: "Copies one site's sign-in between this browser and the sandbox's own. Your browser asks you every time.",
    },
    {
        key: "scripts",
        label: "Run scripts it writes",
        default: "off",
        boolean: true,
        hint: "Only on sites you allow. A script you install keeps running with the sandbox offline. The browser's own Allow User Scripts must be on too.",
    },
    {
        key: "confirm",
        label: "Ask in the browser first",
        default: "sensitive",
        options: [
            { value: "sensitive", label: "For passwords, payments and deleting" },
            { value: "always", label: "For every action" },
            { value: "never", label: "Never" },
        ],
    },
];
