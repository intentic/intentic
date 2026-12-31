import { z } from "zod";
import { AppJobPhaseSchema, AppListingIdSchema, AppOsSchema } from "./native-apps.js";

// PROGRAMS WITH A WINDOW ON ONE OF THE OWNER'S COMPUTERS (2026-12-21), as its machine agent reads and installs them: the
// `device` app source's half on the computer (schemas/native-apps.ts says what the Apps view draws from them). The agent
// lists what is installed (Start menu shortcuts on Windows, freedesktop entries on Linux, /Applications on macOS),
// opens one on its own screen, and installs and removes packages with the computer's own package manager (winget,
// Flatpak or apt, Homebrew casks), each install a job whose progress it keeps. Its tools check "Run programs this
// sandbox sends" themselves; the daemon relays (_sandbox/sandbox native-apps/device/) and advertises nothing the agent
// did not (`apps` in DeviceFacts.features).

// The package managers a computer installs with, by the catalog's own names for their package ids (AppPackagesSchema):
// `debian` is apt on a Debian-family Linux.
export const DeviceAppManagerSchema = z.enum(["winget", "flatpak", "debian", "brew"]);
export type DeviceAppManager = z.infer<typeof DeviceAppManagerSchema>;

// An installed app's id on its computer, stable while it stays installed: a desktop file id, a bundle id, or a digest of
// a shortcut's target. No colon, so the daemon's key `device:<computer>:<app>` reads back without doubt.
export const DEVICE_APP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,63}$/;
export const DeviceAppIdSchema = z.string().regex(DEVICE_APP_ID_PATTERN);

// A package id as its manager spells it (`Discord.Discord`, `org.gimp.GIMP`, `libreoffice-writer`, `visual-studio-code`).
// It goes to the manager as one argument, never through a shell, and never starts with a dash, which would read as an
// option.
export const DevicePackageIdSchema = z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._+@/-]{0,199}$/, "letters, digits and . _ + @ / -, starting with a letter or digit");

export const DeviceAppPackageSchema = z.object({ manager: DeviceAppManagerSchema, id: DevicePackageIdSchema });
export type DeviceAppPackage = z.infer<typeof DeviceAppPackageSchema>;

// The image a desktop entry, a bundle or a shortcut's program gives the app, small: a data: URL, PNG or SVG.
export const DeviceAppIconSchema = z.string().regex(/^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/=]+$/);

export const DeviceAppSchema = z.object({
    id: DeviceAppIdSchema,
    name: z.string().min(1).max(200),
    version: z.string().max(100).optional(),
    icon: DeviceAppIconSchema.optional(),
    // A process of its program is running on this computer now.
    running: z.boolean(),
    // The package it came from, where the agent knows it: a Flatpak or a Debian package's own files, a cask, a winget
    // id winget lists for it, or the package this agent installed it from.
    package: DeviceAppPackageSchema.optional(),
    // The catalog listing it was installed from through this agent (install_app's `listing`), remembered here.
    listing: AppListingIdSchema.optional(),
    // uninstall_app can take it out: its package is known, or Windows holds its uninstaller.
    removable: z.boolean(),
});
export type DeviceApp = z.infer<typeof DeviceAppSchema>;

// What an install or a removal waits on, at this computer: Windows' administrator prompt, a password prompt (polkit's on
// Linux), or the installer's own window asking something.
export const DeviceAppWaitSchema = z.enum(["elevation", "password", "installer"]);
export type DeviceAppWait = z.infer<typeof DeviceAppWaitSchema>;

export const DeviceAppJobIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

export const DeviceAppJobSchema = z.object({
    id: DeviceAppJobIdSchema,
    op: z.enum(["install", "remove"]),
    name: z.string().min(1).max(200),
    listing: AppListingIdSchema.optional(),
    package: DeviceAppPackageSchema.optional(),
    // The installed app it removes, or, once it is done, the one an install made.
    app: DeviceAppIdSchema.optional(),
    phase: AppJobPhaseSchema,
    // Bytes while downloading, else percent of the whole when the manager says one.
    progress: z.object({ done: z.number().nonnegative(), total: z.number().positive().optional() }).optional(),
    detail: z.string().max(120).optional(),
    // Set while `waiting`.
    waiting: DeviceAppWaitSchema.optional(),
    error: z.string().max(500).optional(),
    startedAt: z.string(),
    updatedAt: z.string(),
});
export type DeviceAppJob = z.infer<typeof DeviceAppJobSchema>;

// What `installed_apps` answers: the computer's own kind, the managers it installs with in the order it prefers them
// (an empty list: none here), its apps, and the jobs under way or ended within the last hour.
export const DeviceAppsSchema = z.object({
    os: AppOsSchema,
    managers: z.array(DeviceAppManagerSchema),
    apps: z.array(DeviceAppSchema),
    jobs: z.array(DeviceAppJobSchema),
});
export type DeviceApps = z.infer<typeof DeviceAppsSchema>;

// What `app_job` answers: one job and the tail of what its manager printed, for a person or an agent fixing it.
export const DeviceAppJobReadSchema = DeviceAppJobSchema.extend({ log: z.array(z.string()) });
export type DeviceAppJobRead = z.infer<typeof DeviceAppJobReadSchema>;

// install_app's arguments. `name` and `listing` are carried for the job and the app it makes, nothing more.
export const InstallAppArgsSchema = z
    .object({
        manager: DeviceAppManagerSchema,
        package: DevicePackageIdSchema,
        name: z.string().min(1).max(200),
        listing: AppListingIdSchema.optional(),
    })
    .strict();
export type InstallAppArgs = z.infer<typeof InstallAppArgsSchema>;

// install_app_file's: an installer this sandbox sent here (schemas/device-artifacts.ts), by the path its staging answered.
export const InstallAppFileArgsSchema = z
    .object({
        path: z.string().min(1).max(4096),
        name: z.string().min(1).max(200),
        listing: AppListingIdSchema.optional(),
    })
    .strict();
export type InstallAppFileArgs = z.infer<typeof InstallAppFileArgsSchema>;

// The kinds of installer a computer runs from a file, by its system: those that bring a wizard of their own. A computer
// says it takes them with the `app-files` feature (hosts.ts).
export const DEVICE_INSTALLER_FILES = { windows: [".exe", ".msi"], linux: [], macos: [] } as const satisfies Record<z.infer<typeof AppOsSchema>, readonly string[]>;

export const DeviceAppArgsSchema = z.object({ app: DeviceAppIdSchema }).strict();
export const DeviceAppJobArgsSchema = z.object({ id: DeviceAppJobIdSchema }).strict();

// How many lines of a job's log `app_job` answers with, from its end.
export const APP_JOB_LOG_LINES = 200;
