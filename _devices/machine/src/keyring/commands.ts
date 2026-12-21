import { plural } from "@intentic/base/format";
import type { SealRecipient } from "@intentic/sandbox-contract/keyring-seal";
import { askKeyring, type EntryInfo, inboxOf, type KeyringClientOptions, keyringPaths, type KeyringRequest, KeyringUnavailable, MASTER_PASSWORD_MIN, newRecoveryKey, sealForKeyring } from "@intentic/keyring";
import type { AutostartKind, Item, Ui } from "@intentic/local-agent";
import { civilDayIn, localZone } from "@intentic/sandbox-contract/time/zone";
import type { KeyringShareMode, KeyringState, SealedBox } from "@intentic/sandbox-contract/schemas/keyring";
import { buildChoiceParser, buildRouteMap, type CommandContext, numberParser } from "@stricli/core";
import { buildCommand } from "../cli-ui.js";
import { readLinks } from "../device/config.js";
import { MACHINE_VERSION } from "../version.js";
import { keyringAnswer } from "./answer.js";
import { askpassStatus, installAskpass, uninstallAskpass, type AskpassInstalled } from "./askpass.js";
import { json, type JsonFlags, lifecycleCommands } from "./lifecycle-commands.js";
import {
    type AddFlags,
    addPlan,
    backendConfig,
    type BackendFlags,
    type BackendName,
    editPatch,
    type EditFlags,
    editTakesValue,
    entryName,
    KeyringCliError,
    shareTarget,
    unshareTarget,
} from "./flags.js";
import { readConfirmed, readStdin } from "./secret-input.js";
import { type AskpassAnswer, clock, keyringLine, keyringStatusLine, readAskpassAnswer, readKeyringStatus, supportOf } from "./keyring-status.js";
import { ensureService, installKeyring, keyringState } from "./service.js";
import { appCommands } from "./app-commands.js";

/* `intentic-machine keyring …`: intentic-keyring on this computer, set up, kept and asked from a terminal, and from the
   desktop app, which runs these with --json (answer.ts). A value or a passphrase is never an argument: it is typed with
   echo off, or piped on stdin with --stdin, and a value is sealed to the vault's inbox key before it reaches the pipe, so
   whatever holds the pipe holds ciphertext. The keyring itself asks the person (Windows Hello, polkit, or its recovery
   key) before anything here changes the vault. */

// The keyring's pipe, read at each call rather than at load: HOME is what names it, and a test moves HOME.
const pipe = (): KeyringClientOptions => ({ address: keyringPaths().address });


const NAME = { brief: "The entry's name, as `{{secret:NAME}}` spells it", parse: String, placeholder: "NAME" } as const;


// The terminal handed to a hidden prompt: the live line stops repainting over it while the person types.
const prompted = async <T>(ui: Ui, read: () => Promise<T>): Promise<T> => {
    ui.suspend();
    try {
        return await read();
    } finally {
        ui.resume();
    }
};

// What every value sent in is sealed to: the vault's inbox key, which the keyring says in its state.
const inboxKey = async (): Promise<SealRecipient> => {
    const state = await askKeyring(pipe(), { op: "state" });
    if (!state.ok) {
        throw new KeyringCliError(state.code, state.refusal);
    }
    // Before setup there is no vault, so no inbox key to seal to.
    const inbox = state.setUp ? inboxOf(state.state.keys) : undefined;
    if (inbox === undefined) {
        throw new KeyringCliError("no-keyring", "The keyring is not set up yet: set it up first with `intentic-machine keyring setup`.");
    }
    // With its post-quantum half from a keyring that has one, so the value goes hybrid.
    return inbox;
};

// A value read the way the flags say, and sealed at once: the plain value lives only in this function.
const sealedValue = async (ui: Ui, name: string, from: "stdin" | "terminal", what: string): Promise<SealedBox> => {
    const key = await inboxKey();
    const value = from === "stdin" ? await readStdin() : await prompted(ui, async () => await readConfirmed(what));
    return sealForKeyring(key, name, value);
};

// ---- setup ----

interface SetupFlags extends JsonFlags {
    readonly hello: boolean;
    readonly stdin: boolean;
}

// The passphrase the person chooses at setup, the way they unlock where Hello cannot answer: piped on stdin with --stdin
// (the desktop app), typed twice at a terminal, or none where there is neither (a script), leaving the recovery key alone
// until one is set with the Passwords app.
const chosenPassphrase = async (ui: Ui, flags: SetupFlags): Promise<string | undefined> => {
    if (flags.stdin) {
        return await readStdin();
    }
    if (process.stdin.isTTY !== true || flags.json) {
        return undefined;
    }
    // Windows Hello is Windows' alone: on Linux the check before the passphrase is polkit's.
    const before = process.platform === "win32" ? "Windows Hello or this computer's own check" : "this computer's own check";
    ui.note(`Choose a passphrase for Passwords: you type it to unlock where ${before} can't answer. At least ${String(MASTER_PASSWORD_MIN)} characters.`);
    return await prompted(ui, async () => await readConfirmed("Passphrase"));
};

interface SetupAnswer {
    readonly ok: true;
    readonly path: string;
    readonly askpass: AskpassAnswer;
    readonly autostart: AutostartKind;
    readonly setUp: true;
    readonly alreadySetUp: boolean;
    // Only when this run made the vault: shown once, never stored, the way in when Hello or polkit cannot answer.
    readonly recoveryKey?: string;
    readonly state?: KeyringState;
}

const setup = buildCommand<SetupFlags>({
    docs: { brief: "Install Passwords' protected service (an administrator's yes, once), start it at login, and set up its vault" },
    parameters: {
        flags: {
            hello: { kind: "boolean", brief: "Unlock with Windows Hello where this computer has it (--no-hello: your passphrase, or the recovery key)", default: true },
            stdin: { kind: "boolean", brief: "Read the passphrase you chose from stdin (one trailing newline is dropped); without it a terminal asks for one", default: false },
            json,
        },
    },
    async func(this: CommandContext, flags: SetupFlags) {
        await keyringAnswer<SetupAnswer>(
            this,
            flags.json,
            { doing: "Setting up Passwords", failed: "Passwords was not set up." },
            async (ui) => {
                const support = supportOf(process.platform);
                if (!support.canSetUp) {
                    throw new KeyringCliError("unavailable", support.why ?? "Passwords cannot be set up on this computer.");
                }
                const installed = await installKeyring(MACHINE_VERSION, ui.note);
                const started = await ensureService(ui.note);
                if (!started.state.ok) {
                    return started.state;
                }
                const base = { ok: true, path: installed.path, autostart: started.autostart, setUp: true } as const;
                if (started.state.setUp) {
                    return { ...base, alreadySetUp: true, askpass: await readAskpassAnswer(), state: started.state.state };
                }
                // The recovery key rides the setup op's `passphrase` field, which the vault wraps exactly as it did one; the
                // passphrase the person chose rides `master`, the vault's name for it.
                const master = await chosenPassphrase(ui, flags);
                const recoveryKey = newRecoveryKey();
                const setupOp: Extract<KeyringRequest, { op: "setup" }> = { op: "setup", passphrase: recoveryKey, hello: flags.hello && process.platform === "win32" };
                if (master !== undefined) {
                    setupOp.master = master;
                }
                const done = await askKeyring(pipe(), setupOp);
                if (!done.ok) {
                    return done;
                }
                const after = await keyringState();
                const state = after instanceof KeyringUnavailable || !after.ok ? undefined : after.state;
                const answer: SetupAnswer = { ...base, alreadySetUp: false, askpass: await readAskpassAnswer(), recoveryKey };
                return state === undefined ? answer : { ...answer, state };
            },
            (result, ui) => {
                if (result.recoveryKey !== undefined) {
                    ui.note(`Your recovery key: ${result.recoveryKey}`);
                    ui.note("Write it down and keep it somewhere safe: it is the backup that opens your passwords if you forget your passphrase or this computer's sign-in check is reset. It is shown only now.");
                }
                ui.done(result.alreadySetUp ? `Passwords was set up already, and is running from ${result.path}.` : `Set up Passwords at ${result.path}; it starts at every sign-in.`);
                ui.later([
                    ["keep a password in it", "intentic-machine keyring add NAME"],
                    ...(result.askpass.installed ? [] : ([["let ssh, sudo and git ask it", "intentic-machine keyring askpass install"]] as const)),
                ]);
            },
        );
    },
});

// ---- status ----

const status = buildCommand<JsonFlags>({
    docs: { brief: "Whether the keyring is installed, running, set up and unlocked, and whether ssh, sudo and git ask it" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(this, flags.json, { failed: "The keyring's status could not be read." }, readKeyringStatus, (result, ui) => {
            ui.report("intentic · keyring");
            ui.items([keyringLine(keyringStatusLine(result)), { tone: result.askpass.installed ? "ok" : "skip", name: "askpass", meta: result.askpass.installed ? "ssh, sudo -A and git ask the keyring" : "not set for ssh, sudo and git" }]);
            ui.fields([
                ["vault", keyringPaths().dir],
                ["log", keyringPaths().log],
                ...(result.askpass.path === undefined ? [] : ([["askpass", result.askpass.path]] as const)),
                ...(result.state === undefined ? [] : ([["pending", plural(result.state.pendingInbox, "value")]] as const)),
            ]);
        });
    },
});

// ---- unlock, lock ----

interface UnlockFlags extends JsonFlags {
    readonly minutes?: number;
}

const unlock = buildCommand<UnlockFlags>({
    docs: { brief: "Unlock the vault: for as long as Settings keeps it unlocked, restarts included (30 days by default), until `lock`; `while-here` entries answer their sandboxes unasked until then" },
    parameters: { flags: { minutes: { kind: "parsed", parse: numberParser, optional: true, brief: "For how long, 1 to 720 (default 60), where Settings locks after minutes instead" }, json } },
    async func(this: CommandContext, flags: UnlockFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: "Unlocking the keyring (it asks you)", failed: "The keyring was not unlocked." },
            async () => await askKeyring(pipe(), { op: "unlock", minutes: flags.minutes ?? 60 }),
            (result, ui) => ui.done(`Unlocked the keyring until ${clock(result.unlockedUntil)}.`),
        );
    },
});

const lock = buildCommand<JsonFlags>({
    docs: { brief: "Lock the vault now, also forgetting the unlock kept across restarts: every entry asks again before it answers" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: "Locking the keyring", failed: "The keyring was not locked." },
            async () => await askKeyring(pipe(), { op: "lock" }),
            (_result, ui) => ui.done("Locked the keyring."),
        );
    },
});

// ---- list ----

// What `list` says beside an entry whose askpass answer is remembered, in so many words: it is the weak spot.
export const REMEMBERED_WARNING = "a remembered answer can be collected by any program of yours while it lasts, the agent's commands included";

const shareWords = (entry: EntryInfo): string =>
    entry.shares.length === 0 ? "shared with no sandbox" : entry.shares.map((share) => `${URL.parse(share.sandbox)?.host ?? share.sandbox} (${share.mode})`).join(", ");

/** One entry's row in `keyring list`. Pure. */
export const entryItem = (entry: EntryInfo): Item => ({
    tone: entry.askpassRememberMinutes > 0 ? "warn" : "ok",
    name: entry.name,
    meta: [
        entry.kind,
        entry.source === "keyring" ? undefined : `from ${entry.source}`,
        shareWords(entry),
        entry.askpassRememberMinutes > 0 ? `askpass answer remembered ${entry.askpassRememberMinutes} min: ${REMEMBERED_WARNING}` : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(" · "),
});

const list = buildCommand<JsonFlags>({
    docs: { brief: "List the keyring's entries: names, rules and shares, never values" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { failed: "The keyring's entries could not be listed." },
            async () => await askKeyring(pipe(), { op: "list" }),
            (result, ui) => {
                ui.report("intentic · keyring entries", result.backends.length === 0 ? undefined : `reads from ${result.backends.join(", ")}`);
                if (result.entries.length === 0) {
                    ui.quiet("The keyring holds no entries yet.");
                    ui.later([["keep a password in it", "intentic-machine keyring add NAME"]]);
                    return;
                }
                ui.items(result.entries.map(entryItem));
            },
        );
    },
});

// ---- add, edit, remove ----

const ruleFlags = {
    kind: { kind: "enum", values: ["password", "text"], optional: true, brief: "A password (typed only into a password field) or text (default password)" },
    program: { kind: "parsed", parse: String, variadic: true, optional: true, brief: "A program it may be typed into without asking, by file name or path (repeatable)" },
    package: { kind: "parsed", parse: String, variadic: true, optional: true, brief: "An Android app it may be typed into, by package name (repeatable)" },
    host: { kind: "parsed", parse: String, variadic: true, optional: true, brief: "A site it may go to, exact or *.domain (repeatable)" },
    username: { kind: "parsed", parse: String, optional: true, brief: "The user name that goes with it, for an askpass `Username for` prompt" },
    askpass: { kind: "parsed", parse: String, variadic: true, optional: true, brief: "An askpass prompt it answers: ssh:user@host, ssh-key:/path, sudo, git:https://host, prompt:<text> (repeatable)" },
    rememberMinutes: { kind: "parsed", parse: numberParser, optional: true, brief: "Minutes an askpass answer is remembered without asking again (default 0: ask every time)" },
} as const;

const add = buildCommand<AddFlags, [string]>({
    docs: { brief: "Keep a new entry: a value typed now (or piped with --stdin), or one read from a password manager at each use" },
    parameters: {
        positional: { kind: "tuple", parameters: [NAME] },
        flags: {
            stdin: { kind: "boolean", brief: "Read the value from stdin (one trailing newline is dropped)", default: false },
            ...ruleFlags,
            anyField: { kind: "boolean", brief: "May be typed into a field the program does not mark as a password field", default: false },
            backend: { kind: "enum", values: ["1password", "bitwarden", "keepassxc"], optional: true, brief: "Read the value from this password manager at each use, instead of keeping it" },
            ref: { kind: "parsed", parse: String, optional: true, brief: "With --backend: op://Vault/Item/field, a Bitwarden item, or a KeePassXC Group/Entry" },
            field: { kind: "parsed", parse: String, optional: true, brief: "With --backend bitwarden: password, username, totp or notes" },
            attribute: { kind: "parsed", parse: String, optional: true, brief: "With --backend keepassxc: the attribute to read (default Password)" },
            replace: { kind: "boolean", brief: "Replace an entry of the same name", default: false },
            json,
        },
    },
    async func(this: CommandContext, flags: AddFlags, name: string) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: `Adding ${name} to the keyring (it asks you)`, failed: `${name} was not added.` },
            async (ui) => {
                const plan = addPlan(name, flags);
                const sealed = plan.needsValue ? await sealedValue(ui, plan.name, flags.stdin ? "stdin" : "terminal", `The value of ${plan.name}`) : undefined;
                const answer = await askKeyring(pipe(), { op: "add", name: plan.name, sealed, backend: plan.backend, rules: plan.rules, replace: plan.replace });
                return answer.ok ? { ok: true as const, name: plan.name } : answer;
            },
            (result, ui) => {
                ui.done(`Added ${result.name} to the keyring.`);
                ui.later([["share it with a sandbox", `intentic-machine keyring share ${result.name} --sandbox URL --mode each-use`]]);
            },
        );
    },
});

const edit = buildCommand<EditFlags, [string]>({
    docs: { brief: "Change an entry's rules (a list flag replaces the whole list; --program \"\" empties it), or its value: alone, it asks for a new one" },
    parameters: {
        positional: { kind: "tuple", parameters: [NAME] },
        flags: {
            stdin: { kind: "boolean", brief: "Read a new value from stdin (one trailing newline is dropped)", default: false },
            ...ruleFlags,
            anyField: { kind: "enum", values: ["on", "off"], optional: true, brief: "Whether it may be typed into a field not marked as a password field" },
            json,
        },
    },
    async func(this: CommandContext, flags: EditFlags, name: string) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: `Changing ${name} (the keyring asks you)`, failed: `${name} was not changed.` },
            async (ui) => {
                const entry = entryName(name);
                const patch = editPatch(flags);
                const takes = editTakesValue(flags, patch);
                const sealed = takes === "none" ? undefined : await sealedValue(ui, entry, takes, `The new value of ${entry}`);
                const answer = await askKeyring(pipe(), { op: "edit", name: entry, patch, sealed });
                return answer.ok ? { ok: true as const, name: entry, valueChanged: sealed !== undefined } : answer;
            },
            (result, ui) => ui.done(result.valueChanged ? `Changed the value of ${result.name}.` : `Changed the rules of ${result.name}.`),
        );
    },
});

const remove = buildCommand<JsonFlags, [string]>({
    docs: { brief: "Remove an entry, and with it every share of it: kept in Recently deleted for 30 days (`keyring app undo-remove`)" },
    parameters: { positional: { kind: "tuple", parameters: [NAME] }, flags: { json } },
    async func(this: CommandContext, flags: JsonFlags, name: string) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: `Removing ${name} (the keyring asks you)`, failed: `${name} was not removed.` },
            async () => {
                const entry = entryName(name);
                const answer = await askKeyring(pipe(), { op: "remove", name: entry });
                return answer.ok ? { ok: true as const, name: entry } : answer;
            },
            (result, ui) => ui.done(`Removed ${result.name} from the keyring.`),
        );
    },
});

// ---- share, unshare ----

interface ShareFlags extends JsonFlags {
    readonly sandbox?: string;
    readonly mode: KeyringShareMode;
}

const sandboxFlag = { kind: "parsed", parse: String, optional: true, brief: "The sandbox: its address, or its link's id (`intentic-machine status` lists them)" } as const;

const share = buildCommand<ShareFlags, [string]>({
    docs: { brief: "Share an entry with a sandbox linked to this computer: each-use, while-here or copy" },
    parameters: {
        positional: { kind: "tuple", parameters: [NAME] },
        flags: {
            sandbox: sandboxFlag,
            mode: {
                kind: "enum",
                values: ["each-use", "while-here", "copy"],
                brief: "each-use asks you every time; while-here answers while unlocked; copy keeps a copy in the sandbox",
            },
            json,
        },
    },
    async func(this: CommandContext, flags: ShareFlags, name: string) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: `Sharing ${name} (the keyring asks you)`, failed: `${name} was not shared.` },
            async () => {
                const entry = entryName(name);
                const link = shareTarget(await readLinks(), flags.sandbox);
                const answer = await askKeyring(pipe(), { op: "share", name: entry, sandbox: link.sandboxUrl, machine: link.id, mode: flags.mode });
                return answer.ok ? { ok: true as const, name: entry, sandbox: link.sandboxUrl, machine: link.id, mode: flags.mode, fingerprint: answer.fingerprint } : answer;
            },
            (result, ui) => {
                ui.note(`The sandbox's signing key is ${result.fingerprint}, as the prompt showed it.`);
                ui.done(`Shared ${result.name} with ${result.sandbox} (${result.mode}).`);
            },
        );
    },
});

interface UnshareFlags extends JsonFlags {
    readonly sandbox?: string;
}

const unshare = buildCommand<UnshareFlags, [string]>({
    docs: { brief: "Stop sharing an entry with a sandbox" },
    parameters: { positional: { kind: "tuple", parameters: [NAME] }, flags: { sandbox: sandboxFlag, json } },
    async func(this: CommandContext, flags: UnshareFlags, name: string) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: `Unsharing ${name}`, failed: `${name} is still shared.` },
            async () => {
                const entry = entryName(name);
                const sandbox = unshareTarget(await readLinks(), flags.sandbox);
                const answer = await askKeyring(pipe(), { op: "unshare", name: entry, sandbox });
                return answer.ok ? { ok: true as const, name: entry, sandbox } : answer;
            },
            (result, ui) => ui.done(`${result.name} is no longer shared with ${result.sandbox}.`),
        );
    },
});

// ---- backend ----

const BACKENDS: readonly BackendName[] = ["1password", "bitwarden", "keepassxc"];

const backend = buildCommand<BackendFlags, [BackendName]>({
    docs: { brief: "Tell the keyring how to reach a password manager its entries read from" },
    parameters: {
        positional: { kind: "tuple", parameters: [{ brief: "1password, bitwarden or keepassxc", parse: buildChoiceParser(BACKENDS), placeholder: "1password|bitwarden|keepassxc" }] },
        flags: {
            cli: { kind: "parsed", parse: String, optional: true, brief: "The manager's command (default op, bw or keepassxc-cli)" },
            account: { kind: "parsed", parse: String, optional: true, brief: "1password: the account to read from" },
            tokenEntry: { kind: "parsed", parse: String, optional: true, brief: "1password: the entry holding a service-account token, for reads without the app's prompt" },
            passwordEntry: { kind: "parsed", parse: String, optional: true, brief: "bitwarden, keepassxc: the entry holding the master or database password" },
            database: { kind: "parsed", parse: String, optional: true, brief: "keepassxc: the database file" },
            keyFile: { kind: "parsed", parse: String, optional: true, brief: "keepassxc: the database's key file" },
            json,
        },
    },
    async func(this: CommandContext, flags: BackendFlags, name: BackendName) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: `Setting up ${name} for the keyring (it asks you)`, failed: `${name} was not set up.` },
            async () => {
                const answer = await askKeyring(pipe(), { op: "backend", config: backendConfig(name, flags) });
                return answer.ok ? { ok: true as const, backend: name } : answer;
            },
            (result, ui) => ui.done(`The keyring reads entries from ${result.backend} from now on.`),
        );
    },
});

// ---- askpass ----

const askpassDrawn = (result: AskpassInstalled, ui: Ui, installed: boolean): void => {
    const file = result.file ?? "";
    if (result.profile !== undefined && installed) {
        // The user manager has it at once (askpass.ts); a desktop signed in before keeps the environment it began with.
        ui.note(
            result.nextSignIn === true
                ? `Written to ${file}. Programs your user's systemd starts have it now; your desktop's terminals once you sign out and back in.`
                : `Written to ${file}, which your desktop reads.`,
        );
        ui.note("For a shell that does not come from your desktop (over ssh, on a console), or one sooner, add these lines to your shell's profile:");
        for (const line of result.profile) {
            ui.note(line);
        }
        ui.note("sudo asks askpass only as `sudo -A`.");
    }
    if (result.profile !== undefined && !installed) {
        if (result.removed === true) {
            ui.note(`Removed ${file}. Terminals already open, and your desktop until you sign out and back in, still point at intentic-askpass.`);
        }
        ui.note("Remove these lines from your shell profile, where you added them:");
        for (const line of result.profile) {
            ui.note(line);
        }
    }
    ui.done(installed ? "ssh, sudo -A and git ask the keyring for passwords from now on." : "ssh, sudo and git no longer ask the keyring.");
};

const askpassInstall = buildCommand<JsonFlags>({
    docs: { brief: "Point ssh, sudo -A and git at intentic-askpass for your user" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: "Pointing ssh, sudo and git at the keyring", failed: "askpass was not set up." },
            async () => ({ ok: true as const, ...(await installAskpass()) }),
            (result, ui) => askpassDrawn(result, ui, true),
        );
    },
});

const askpassUninstall = buildCommand<JsonFlags>({
    docs: { brief: "Stop ssh, sudo and git asking intentic-askpass" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { doing: "Taking ssh, sudo and git off the keyring", failed: "askpass is still set." },
            async () => ({ ok: true as const, ...(await uninstallAskpass()) }),
            (result, ui) => askpassDrawn(result, ui, false),
        );
    },
});

const askpassStatusCommand = buildCommand<JsonFlags>({
    docs: { brief: "Whether ssh, sudo and git ask intentic-askpass for your user" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { failed: "askpass's status could not be read." },
            async () => ({ ok: true as const, ...(await askpassStatus()) }),
            (result, ui) => {
                ui.report("intentic · askpass");
                ui.items([{ tone: result.installed ? "ok" : "skip", name: "askpass", meta: result.installed ? "ssh, sudo -A and git ask the keyring" : "not set" }]);
                ui.fields(Object.entries(result.variables).map(([variable, value]) => [variable, value ?? ""] as const));
            },
        );
    },
});

// ---- sync ----

const syncStatus = buildCommand<JsonFlags>({
    docs: { brief: "The keyring's sync key and the keyrings on your other computers it keeps in step with" },
    parameters: { flags: { json } },
    async func(this: CommandContext, flags: JsonFlags) {
        await keyringAnswer(
            this,
            flags.json,
            { failed: "The keyring's sync could not be read." },
            async () => await askKeyring(pipe(), { op: "sync-state" }),
            (result, ui) => {
                ui.report("intentic · keyring sync", `revision ${result.sync.revision}`);
                ui.fields([["sync key", result.sync.key]]);
                if (result.sync.peers.length === 0) {
                    ui.quiet("Paired with no other computer's keyring.");
                    return;
                }
                ui.items(result.sync.peers.map((peer) => ({ tone: "ok", name: peer.device, meta: `paired ${civilDayIn(peer.pairedAt, localZone())}` })));
            },
        );
    },
});

export const keyringCommands = {
    setup,
    status,
    unlock,
    lock,
    list,
    add,
    edit,
    remove,
    share,
    unshare,
    backend,
    askpass: buildRouteMap({
        routes: { install: askpassInstall, uninstall: askpassUninstall, status: askpassStatusCommand },
        docs: { brief: "Let ssh, sudo and git ask the keyring for passwords" },
    }),
    sync: buildRouteMap({ routes: { status: syncStatus }, docs: { brief: "The keyring's sync with your other computers" } }),
    // The Passwords app's verbs (app-commands.ts), what the desktop app calls with one JSON object on stdin.
    app: appCommands,
    ...lifecycleCommands,
};
