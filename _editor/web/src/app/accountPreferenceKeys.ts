// WHICH PREFERENCES FOLLOW THE ACCOUNT (accountPreferences.ts syncs them): a list of its own so the test can hold it to the
// platform's rule for a preference's name and to how many it keeps, which a key added here must also meet.

/** What follows the account: how the app looks, and how its technical screens read. */
export const ACCOUNT_PREFERENCE_KEYS: readonly string[] = [
    `ui-color-scheme`,
    `ui-skin`,
    `ui-wallpaper`,
    `ui-text-size`,
    `ui-locale`,
    `ui-file-nesting`,
    `ui-changes-by-module`,
    `ui-changes-largest-first`,
    `ui-chat-show-tool-calls`,
    `ui-agents-live-metrics`,
    // What the file tree lists, and how a diff and a file read (workbench/window/useLayout.ts).
    `ui-workspace-show-ignored`,
    `ui-workspace-hide-tests`,
    `ui-workspace-hide-technical`,
    `ui-diff-open`,
    `ui-diff-layout`,
    `ui-diff-prose`,
    `ui-diff-document`,
    `ui-diff-show-comments`,
    `ui-file-hide-comments`,
    `ui-markdown-outline`,
    // Whether words spoken hands-free go by themselves after a pause or wait for Send (models/voice/voiceSend.ts).
    `ui-voice-send`,
    // The sandboxes on the strip of Intentic Browser's window wherever this person signs in (models/home/pinnedSandboxes.ts).
    `ui-pinned-sandboxes`,
    // The sandboxes this person used last, wherever that was: the one a new sign-in opens (client/sandbox/recentSandboxes.ts).
    `ui-recent-sandboxes`,
    // Which of their sandboxes this person's assistant lives in, and what is still to be connected to it
    // (models/home/assistantSandbox.ts, assistantJoins.ts).
    `ui-assistant-sandbox`,
    `ui-assistant-joins`,
    // The new sandboxes not to be offered another one's things again (models/copies/notOffered.ts).
    `ui-copy-not-offered`,
    // Whether updates go in by themselves while nobody is there or are offered as they are out, and whether that was said
    // (app/preferences/updatePace.ts).
    `ui-update-pace`,
    `ui-update-pace-told`,
    // Whether the platform says that a sandbox cannot be reached (app/preferences/silenceMessages.ts); it reads it there.
    `ui-sandbox-silence`,
];
// Left out on purpose. `ui-audience`: the words are the sandbox's mode's (client/sandbox/audienceSync.ts).
// `ui-profile`: which link brought this browser, a fact about the browser.

/**
 * What the Android app keeps for its pages, as for the screens it draws itself, so they are neither taken from the account
 * there nor given to it: the look it hands over, and the phone's own language and text size (router/nativeHandoff.ts).
 */
export const PHONE_APP_LOOK_KEYS: readonly string[] = [`ui-color-scheme`, `ui-skin`];
export const PHONE_KEYS: readonly string[] = [`ui-locale`, `ui-text-size`];
