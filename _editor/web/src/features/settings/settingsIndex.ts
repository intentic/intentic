import { t } from "@intentic/ui/i18n";
import { analyticsAvailable } from "../../app/analyticsConsent";
import { localFace } from "../../app/environments/local";
import { embedded, nativeSetsLanguage } from "../../app/environments/nativeApp";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import type { HubPage, SettingEntry } from "../../workbench/hub/hubSearch";
import type { SettingsSection } from "./settingsNav";

// The settings hub's cards, as the hub's search and the palette find them (workbench/hub/hubSearch.ts): beside
// settingsNav.ts, which names the pages, for the same reason that table exists. Each `id` is the `data-setting` mark on
// the card it names, and hubSearch.test.ts holds the two to each other, so a card renamed, moved or removed here is
// refused there rather than found by a search that lands on nothing.
//
// A card is listed when it is a setting someone comes looking for: a page's state (a plan's checkout, a token just
// minted) is the page's, and the page is the answer. `shown` repeats the page's own `v-if` on the card, so an answer is
// only offered where the page draws it.

/**
 * The hub's pages as the search offers them: each section, then each page drawn at the foot of one (settingsNav.ts
 * `within`) under the section it sits on. A part is opened at its old address, which the router sends to its anchor on
 * that section's page.
 */
export const settingsPages = (sections: readonly SettingsSection[]): readonly HubPage[] =>
    sections.flatMap(({ slug, label, icon, within = [] }) => [
        { slug, label, icon },
        ...within.map((part) => ({ slug: part.slug, label: part.label, icon: part.icon, row: label })),
    ]);

/** The words people use for a page that its name does not hold, by slug. */
export const settingsPageTerms = () =>
    ({
        profile: t(`settings.search.pages.profile`),
        billing: t(`settings.search.pages.billing`),
        appearance: t(`settings.search.pages.appearance`),
        notifications: t(`settings.search.pages.notifications`),
        keybindings: t(`settings.search.pages.keybindings`),
        tokens: t(`settings.search.pages.tokens`),
        organisation: t(`settings.search.pages.organisation`),
        access: t(`settings.search.pages.access`),
        data: t(`settings.search.pages.data`),
    }) satisfies Readonly<Record<string, string>>;

// The words are read by the entries' own functions, when a search asks, since at import time no catalog is registered
// to read them from.
export const SETTINGS_CARDS: readonly SettingEntry[] = [
    // Profile.
    { id: `display-name`, slug: `profile`, title: () => t(`settings.settingsProfile.displayName`), terms: () => [t(`settings.search.displayName`)] },
    {
        id: `sign-in`,
        slug: `profile`,
        title: () => t(`settings.settingsProfile.signIn`),
        terms: () => [t(`settings.settingsProfile.emailCode`), t(`settings.settingsProfile.google`), t(`settings.search.signIn`)],
    },
    // Drawn only where the sandbox's house rule leaves privacy to each author (SettingsConversations.vue).
    {
        id: `start-private`,
        slug: `profile`,
        title: () => t(`settings.conversations.title`),
        terms: () => [t(`sandbox.sealHouse.mode.private`)],
    },

    // Appearance: its look one row at a time, since each row is a setting of its own that people name outright ("theme",
    // "language"), then the developer's cards a maker's page leaves out.
    {
        id: `language`,
        slug: `appearance`,
        title: () => t(`settings.appearance.look.language`),
        terms: () => [t(`settings.search.language`)],
        shown: () => !embedded() || nativeSetsLanguage(),
    },
    { id: `theme`, slug: `appearance`, title: () => t(`settings.appearance.look.theme`), terms: () => [t(`settings.search.theme`)] },
    {
        id: `wallpaper`,
        slug: `appearance`,
        title: () => t(`settings.appearance.look.wallpaper`),
        terms: () => [t(`settings.search.wallpaper`)],
        // The app draws its own board, with no picture behind it, and takes the phone's own text size.
        shown: () => !embedded(),
    },
    {
        id: `text-size`,
        slug: `appearance`,
        title: () => t(`settings.appearance.look.textSize`),
        terms: () => [t(`settings.search.textSize`)],
        shown: (reader) => reader.phone && !embedded(),
    },
    {
        id: `file-tree`,
        slug: `appearance`,
        title: () => t(`settings.appearance.explorer.group`),
        // What the explorer filters out (ignored files, tests, technical files) is its own menu's, not a card here.
        terms: () => [t(`settings.appearance.explorer.fileNesting`)],
        shown: (reader) => !reader.maker,
    },
    {
        id: `changes-list`,
        slug: `appearance`,
        title: () => t(`shared.changes`),
        terms: () => [
            t(`settings.appearance.changes.groupByModule`),
            t(`settings.appearance.changes.largestFirst`),
            t(`settings.appearance.changes.diffOpen`),
            t(`settings.search.changesList`),
        ],
    },
    {
        id: `tool-calls`,
        slug: `appearance`,
        title: () => t(`chat.words.showToolCalls`),
        terms: () => [t(`settings.search.toolCalls`)],
        // The app draws its conversations itself, and keeps this choice in them.
        shown: (reader) => !reader.maker && !embedded(),
    },
    {
        id: `status-bar`,
        slug: `appearance`,
        title: () => t(`settings.appearance.statusBar.group`),
        terms: () => [t(`settings.appearance.statusBar.liveMetrics`), t(`settings.search.statusBar`)],
        // A phone has no status bar and draws no gauges (SettingsAppearance.vue).
        shown: (reader) => !reader.maker && !reader.phone,
    },

    // Notifications: the desktop app's own notices, then what a phone or a browser is sent, then what the tab or the
    // app's icon shows, then the sounds, then when Intentic itself updates.
    {
        id: `desktop-notifications`,
        slug: `notifications`,
        title: () => t(`settings.settingsNotifications.desktopNotices`),
        terms: () => [t(`settings.settingsNotifications.chimeAsks`), t(`settings.settingsNotifications.chimeFinished`)],
        shown: (reader) => reader.app,
    },
    {
        id: `push-notifications`,
        slug: `notifications`,
        title: () => t(`settings.settingsNotifications.pushNotifications`),
        terms: () => [t(`settings.settingsNotifications.notifyDevice`), t(`settings.search.pushNotifications`)],
    },
    {
        id: `push-reach`,
        slug: `notifications`,
        title: () => t(`settings.settingsNotifications.reach`),
        terms: () => [
            t(`settings.settingsNotifications.reachAll`),
            t(`settings.settingsNotifications.reachSmart`),
            t(`settings.settingsNotifications.reachAsks`),
            t(`settings.search.pushReach`),
        ],
        shown: () => supportsRoute(`push.reach`),
    },
    {
        id: `sandbox-silence`,
        slug: `notifications`,
        title: () => t(`settings.settingsNotifications.silence`),
        terms: () => [t(`settings.search.silence`)],
    },
    {
        id: `status-badge`,
        slug: `notifications`,
        title: (reader) => (reader.app ? t(`settings.settingsNotifications.appIcon`) : t(`settings.settingsNotifications.browserTab`)),
        terms: () => [t(`settings.search.statusBadge`)],
        // The phone app's page has no tab, and no icon to mark.
        shown: () => !embedded(),
    },
    {
        id: `sounds`,
        slug: `notifications`,
        title: () => t(`settings.settingsNotifications.sounds`),
        terms: () => [
            t(`settings.settingsNotifications.chimeAlerts`),
            ...(embedded() ? [] : [t(`settings.settingsNotifications.chimeAsks`), t(`settings.settingsNotifications.chimeFinished`)]),
            t(`settings.search.sounds`),
        ],
    },

    {
        id: `updates`,
        slug: `notifications`,
        title: () => t(`settings.settingsNotifications.updates`),
        terms: () => [t(`settings.settingsNotifications.updatesAway`), t(`settings.settingsNotifications.updatesAsap`), t(`settings.search.updates`)],
    },

    // When spoken words go, drawn at the foot of Notifications (settingsNav.ts `within`): the first row of Voice's list, or
    // on its own in a phone's browser.
    {
        id: `voice-send`,
        slug: `notifications`,
        partLabel: () => t(`settings.section.dictation`),
        title: () => t(`settings.settingsDictation.send`),
        terms: () => [t(`settings.search.voiceSend`)],
        // The app hears words in a box of its own, and they wait for Send there.
        shown: () => !embedded(),
    },

    // Voice, drawn at the foot of Notifications (settingsNav.ts `within`): one list, and only where a desktop-sized
    // window can listen, as the part itself is.
    {
        id: `wake-word`,
        slug: `notifications`,
        partLabel: () => t(`settings.section.voice`),
        title: () => t(`settings.settingsVoice.listen`),
        terms: () => [t(`settings.settingsVoice.names`), t(`settings.search.wakeWord`)],
        shown: (reader) => !reader.phone,
    },
    {
        id: `microphone`,
        slug: `notifications`,
        partLabel: () => t(`settings.section.voice`),
        title: () => t(`settings.settingsVoice.mic`),
        terms: () => [t(`settings.search.wakeWord`)],
        shown: (reader) => !reader.phone,
    },

    // Organisations: a local window has no account session of its own, so its page only hands the reader to the workspace.
    {
        id: `organisation-workspace`,
        slug: `organisation`,
        title: () => t(`organisations.console.yours`),
        terms: () => [t(`organisations.console.openInWorkspace`)],
        shown: () => localFace() !== undefined,
    },

    // Access map: one drawing, found by what people ask of it.
    {
        id: `access-map`,
        slug: `access`,
        title: () => t(`settings.section.access`),
        terms: () => [t(`settings.search.pages.access`)],
    },

    // Data & privacy.
    {
        id: `product-analytics`,
        slug: `data`,
        title: () => t(`settings.analytics.title`),
        terms: () => [t(`settings.search.productAnalytics`)],
        shown: () => analyticsAvailable(),
    },
    {
        id: `export-data`,
        slug: `data`,
        title: () => t(`settings.settingsData.exportMyData`),
        terms: () => [t(`settings.search.exportData`)],
    },
    {
        id: `delete-account`,
        slug: `data`,
        title: () => t(`settings.settingsData.deleteAccount`),
        terms: () => [t(`settings.search.deleteAccount`)],
    },
];
