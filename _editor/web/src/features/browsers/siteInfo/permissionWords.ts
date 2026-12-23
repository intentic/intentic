import type { BrowserPermission } from "@intentic/sandbox-contract/schemas/browser-tools";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// How each permission a site can ask for reads: in the prompt as what it lets the site do, in the site's info as its name, and
// the glyph beside it.

export const permissionWords = (permission: BrowserPermission): string => {
    switch (permission) {
        case `notifications`:
            return t(`browsers.tools.permission.notifications`);
        case `geolocation`:
            return t(`browsers.tools.permission.geolocation`);
        case `clipboard-read`:
            return t(`browsers.tools.permission.clipboard`);
        case `camera`:
            return t(`browsers.tools.permission.camera`);
        case `microphone`:
            return t(`browsers.tools.permission.microphone`);
    }
};

// The same as what a site may do, where the browser has a camera and a microphone to give (this computer's own).
export const permissionDoes = (permission: BrowserPermission): string => {
    switch (permission) {
        case `camera`:
            return t(`browsers.tools.permission.useCamera`);
        case `microphone`:
            return t(`browsers.tools.permission.useMicrophone`);
        case `notifications`:
        case `geolocation`:
        case `clipboard-read`:
            return permissionWords(permission);
    }
};

// Its name beside the choice made about it, in the site's info: a noun, so a row keeps to one line in every language.
export const permissionName = (permission: BrowserPermission): string => {
    switch (permission) {
        case `notifications`:
            return t(`browsers.tools.permissionName.notifications`);
        case `geolocation`:
            return t(`browsers.tools.permissionName.geolocation`);
        case `clipboard-read`:
            return t(`browsers.tools.permissionName.clipboard`);
        case `camera`:
            return t(`browsers.tools.permissionName.camera`);
        case `microphone`:
            return t(`browsers.tools.permissionName.microphone`);
    }
};

export const PERMISSION_ICONS = {
    notifications: `comments`,
    geolocation: `pin`,
    "clipboard-read": `copy`,
    camera: `camera`,
    microphone: `microphone`,
} as const satisfies Readonly<Record<BrowserPermission, IconName>>;

// The ones a person decides here; the sandbox has no camera or microphone to give, and says so instead.
export const DECIDED: readonly BrowserPermission[] = [`notifications`, `geolocation`, `clipboard-read`];

// A site as a person reads it: its host, without the scheme.
export const siteName = (origin: string | undefined): string | undefined => (origin === undefined || !URL.canParse(origin) ? undefined : new URL(origin).host);
