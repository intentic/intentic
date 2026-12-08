import { z } from "zod";

// THE APPS A SANDBOX CAN SHOW ON ITS OWNER'S SCREEN (2026-12-07): the graphical apps installed in it, read from their
// freedesktop `.desktop` entries, which Intentic OS's launcher lists from every sandbox allowed to draw and starts
// through the sandbox's `on-screen` (docs/architecture/os.md "The screen").

// A desktop file id without its `.desktop` (`org.gnome.Calculator`, `htop`), or one of the daemon's own (`_browser`, the
// sandbox's own Chromium): a name the daemon looks up in its list, never a path it opens.
export const SCREEN_APP_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;

export const ScreenAppSchema = z.object({
    id: z.string().regex(SCREEN_APP_ID_PATTERN),
    name: z.string().min(1).describe("The entry's Name, as the app calls itself."),
    // What the entry says it is (GenericName, else Comment): "Web Browser", "Process Viewer". Null when it says nothing.
    note: z.string().nullable(),
    // A data: URL (PNG or SVG) the editor draws as it stands; null when the entry names no icon this sandbox has, or
    // one too large to carry in a list.
    icon: z.string().nullable(),
    // A Chromium-family browser: started on the screen with a DevTools port on the sandbox's loopback and a profile of
    // its own, so the sandbox's agent can drive the window the owner sees (bin/on-screen).
    drivable: z.boolean(),
});
export type ScreenApp = z.infer<typeof ScreenAppSchema>;

export const ScreenAppsSchema = z.object({
    // The owner lets this sandbox draw on the screen of the computer it runs on now: its screen socket is there.
    drawing: z.boolean(),
    // Why it cannot draw, in a sentence for the owner; null while it can.
    reason: z.string().nullable(),
    // Listed whether or not it may draw, so a launcher can say what it would offer.
    apps: z.array(ScreenAppSchema),
    // THE OWNER'S BROWSER IN THIS SANDBOX (2026-12-08): the id of the app a web link opens in when Intentic OS hands one
    // to this sandbox (the sandbox in the dock): its first drivable browser, the sandbox's own Chromium where nothing
    // else is installed. Null when it has none, and the link opens on the app's own link card instead.
    browser: z.string().regex(SCREEN_APP_ID_PATTERN).nullable(),
});
export type ScreenApps = z.infer<typeof ScreenAppsSchema>;

export const ScreenAppIdParamSchema = z.object({ id: z.string().regex(SCREEN_APP_ID_PATTERN) });

// A web page to open: http or https only, so nothing a launch is handed reads as a local file or a browser flag.
export const ScreenUrlSchema = z.url({ protocol: /^https?$/ });

export const ScreenAppLaunchSchema = ScreenAppIdParamSchema.extend({
    // The page the app opens; only a drivable app (a browser) takes one.
    url: ScreenUrlSchema.optional(),
});
export type ScreenAppLaunch = z.infer<typeof ScreenAppLaunchSchema>;
