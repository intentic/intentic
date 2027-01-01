import { PROFILE_STORAGE_KEY } from "@intentic/constants";
import { accountKey, accountKeys, deviceKey, onAccountCleared, sandboxKeys, settingKey, settingKeys } from "@intentic/ui/storage";
import { deleteAccountDatabases } from "./accountDatabases";

// The kit's one door to browser storage (`@intentic/ui/storage`: safe reads and writes, JSON through a schema, the
// device / account / sandbox scopes), plus every key the signed-in account leaves in this browser, declared HERE rather
// beside each store. Sign-out clears what the scope registry knows, and a store whose module never loaded in this page
// (a chunk the reader never opened) has registered nothing by then; declared in this module, which sign-out imports,
// each is known from the first paint.
export {
    ACCOUNT_POINTER_KEY,
    type AccountClearer,
    accountPartition,
    clearAccountStorage,
    clearEveryAccountStorage,
    deviceKey,
    isAccountKey,
    isSettingKey,
    onAccountCleared,
    type OpenedPartition,
    openAccountPartition,
    removeStoredValue,
    resetAccountPartitionForTests,
    sealAccountWrites,
    type StorageArea,
    type StoredJsonValue,
    storedJson,
    storedKeys,
    type StoredSchema,
    storedValue,
    settingKey,
    storeJson,
    storeValue,
} from "@intentic/ui/storage";

// Every `ui-*` key is a setting, the signed-in account's own (@intentic/ui/storage), save this one: which link brought
// this browser (@intentic/constants profile.ts), written before any module runs by index.html, a fact about the browser
// that nobody chose. Declared here, which every page loads before it opens a drawer, so no drawer ever takes it.
export const PROFILE_KEY = deviceKey(PROFILE_STORAGE_KEY);

// The credentials each account proves itself to its sandboxes with, in its own drawer: the daemon session minted for
// it, per sandbox (client/session/sandboxSession.ts), and the Google ID token it last signed in to them with, per web
// client (client/auth/useGoogleIdentity.ts). Kept beside each other's for a sandbox two accounts can open, never
// handed from one to the other.
export const daemonSessionKey = sandboxKeys(`intentic.session.`);
export const googleCredentialKey = accountKeys(`intentic.gid.`);

// Which sandbox this browser last had open: the account's, so the next person to sign in is not put on it.
export const ACTIVE_SANDBOX_KEY = accountKey(`intentic.activeSandboxId`);
// Whose assistant Intentic OS has on its desktop, where that is another than its own (features/home/AssistantAlone.vue).
export const DESKTOP_ASSISTANT_KEY = accountKey(`intentic.desktopAssistant`);
// The sandboxes this browser last reached over loopback, by row id (client/endpoint/onThisComputer.ts).
export const ON_THIS_COMPUTER_KEY = accountKey(`intentic.onThisComputer`);
/** The standing failures already counted (models/agent-status/countedFailures.ts): turns that failed, and lands. */
export const COUNTED_TURN_FAILURES_KEY = accountKey(`intentic.countedTurnFailures`);
export const COUNTED_LAND_FAILURES_KEY = accountKey(`intentic.countedLandFailures`);

// Which classes each extension bundle last run here names (extension-host/classes/extensionClasses.ts).
export const EXTENSION_CLASSES_KEY = accountKey(`intentic.extensionClasses`);

// The chat's tabs, per sandbox (models/conversations/tabs/tabSnapshot.ts).
export const chatTabsKey = sandboxKeys(`intentic.chatTabs.`);
// The last prompts sent, per sandbox (features/chat/drafts/inputHistory.ts).
export const inputHistoryKey = sandboxKeys(`intentic.inputHistory.`);
// The files last opened, per sandbox, for quick-open to list first (models/workspace/search/recentFilesStore.ts).
export const recentFilesKey = sandboxKeys(`intentic.recentFiles.`);
// This browser's copy of every unsent message, per sandbox (models/conversations/drafts/composerDrafts.ts).
export const composerDraftsKey = sandboxKeys(`intentic.composerDrafts.`);
// What is written to each contact and not sent, per sandbox (models/contacts/messageDrafts.ts).
export const messageDraftsKey = sandboxKeys(`intentic.messageDrafts.`);
// Where a chat closed unsent kept its words before the sandbox held drafts: read once into the copy above, then removed.
export const closedDraftsKey = sandboxKeys(`intentic.closedDrafts.`);
// Messages sent while the sandbox could not be reached, waiting to go out again, per sandbox (models/conversations/session/sendOutbox.ts).
export const outboxKey = sandboxKeys(`intentic.outbox.`);
// A half-answered question card, per request (features/chat/drafts/questionDraft.ts).
export const questionDraftKey = accountKeys(`intentic.questionDraft.`);
// What each app an agent showed was allowed, and what it kept, per sandbox (features/chat/transcript/document/app/appGrants.ts).
export const documentAppsKey = sandboxKeys(`intentic.documentApps.`);
// The commit message being written, per sandbox (features/workspace/changes/commit/commitMessage.ts).
export const commitMessageKey = sandboxKeys(`intentic.commitMessage.`);
// How long the last commit messages took to draft, for the field's progress ring (features/workspace/changes/commit/draftPace.ts).
export const commitDraftPaceKey = accountKey(`intentic.commitDraftPace`);
// How long each sandbox's last wakes took, for the ring its next one fills (features/sandbox/gates/wait/wakePace.ts).
export const wakePaceKey = sandboxKeys(`intentic.wakePace.`);
// Whether this device has offered the account the preferences it holds (app/accountPreferences.ts); sign-out forgets it.
export const PREFERENCES_OFFERED_KEY = accountKey(`intentic.preferencesOffered`);
// The reader's own order of the account's sandboxes (models/home/sandboxOrder.ts): ids of the account's sandboxes, which
// another account on this browser has no business arranging. A setting, so a sign-out keeps it for it.
export const SANDBOX_ORDER_KEY = settingKey(`ui-sandbox-order`);
// The tiles a reader pinned to the rail, per sandbox (shell/rail/railPins.ts), and the names, colors and icons they gave its
// terminals (models/terminal/terminalMeta.ts): settings, so a sign-out keeps them and another account has its own.
export const railPinsKey = settingKeys(`intentic.railPins.`);
// The folders they put on a new tab, of the sandbox their PC came with (models/workspace/tree/pinnedFolders.ts).
export const pinnedFoldersKey = settingKeys(`intentic.pinnedFolders.`);
export const terminalMetaKey = settingKeys(`ui-terminal-meta-`);
// The page the installed app last showed (router/recentRoute.ts), which names the account's sandbox: the next account in
// is not reopened on it.
export const LAST_ROUTE_KEY = accountKey(`intentic.lastRoute`);
// Whether a sandbox's access names more than one person, as this account last heard (models/sandbox/useSandboxSharedAccess.ts):
// an owner reads its roster, a member is always one of two, so the answer is the account's.
export const sharedAccessKey = sandboxKeys(`intentic.sharedAccess.`);
// The size each markdown document's workspace picture last loaded at, per sandbox (lib/markdown/pictureSizes.ts).
export const pictureSizesKey = sandboxKeys(`intentic.pictureSizes.`);
// When a setup last opened a sandbox it had just set up, per sandbox (models/sandbox/live/justSetUp.ts).
export const justSetUpKey = sandboxKeys(`intentic.justSetUp.`);
// Whether the chat's usage rail last had anything to show, per sandbox (features/chat/panel/capacity/capacityMemory.ts).
export const capacityRailKey = sandboxKeys(`intentic.capacityRail.`);
// The board's last roster heard, per sandbox, painted before the stream answers (models/fleet/useAgents-registry.ts).
export const rosterKey = sandboxKeys(`intentic.roster.`);
// The reader's file review marks, one entry per sandbox and agent.
export const reviewMarksKey = sandboxKeys(`intentic.reviewMarks.`);
// The folder a computer's sandboxes were last backed up into or restored from, per computer key: where its restore after a
// reinstall looks first (features/sandbox/devices/backups/useDeviceBackups.ts).
export const backupFolderKey = accountKeys(`intentic.backupFolder.`);
// The terminals on the owner's connected computers this browser has open as tabs, per sandbox (models/terminal/deviceTerminals.ts).
export const deviceTerminalsKey = sandboxKeys(`intentic.deviceTerminals.`);
// The terminals of conversations that run on a runner this browser has open as tabs, per sandbox (models/terminal/runnerTerminals.ts).
export const runnerTerminalsKey = sandboxKeys(`intentic.runnerTerminals.`);

// The transcript mirror (models/conversations/transcript/transcriptCache.ts): up to its last few hundred messages per
// conversation, in IndexedDB, one database per account (accountDatabases.ts). Deleted with that account; a window holding
// it open closes on the version change, so the delete is never blocked by this page.
export const TRANSCRIPT_DATABASE = `intentic.chat`;
// The loading placeholders' imprints (lib/skeletonPersistence.ts): the shapes of the account's sandboxes' views, how many
// secrets, rows and agents each one held, so the account's too.
export const SKELETON_DATABASE = `intentic.skeletons`;
// This browser's key for each of the account's sandboxes (client/session/deviceKey.ts): a session is bound to it, so it goes
// with the sessions, and a new sign-in makes another.
export const DEVICE_KEY_DATABASE = `intentic.deviceKeys`;

onAccountCleared((account) => deleteAccountDatabases(DEVICE_KEY_DATABASE, account));
onAccountCleared((account) => deleteAccountDatabases(TRANSCRIPT_DATABASE, account));
onAccountCleared((account) => deleteAccountDatabases(SKELETON_DATABASE, account));
