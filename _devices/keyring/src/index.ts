// intentic-keyring as a library: the pipe's protocol and a client for it, for intentic-machine and intentic-askpass,
// the sealing a value needs before it is sent in, what each browser's extension last said about saving sign-ins
// (native-host/browser-status.ts), and Firefox's saved passwords read for an import (import/). The
// keyring's own process (serve.ts, core.ts) is not exported: nothing else runs its vault.

export { keptBySystem, keyringAddress, keyringPaths, KEYRING_HOME, SYSTEM_KEYRING, type KeyringPaths } from "./address.js";
export { askKeyring, KeyringUnavailable, type KeyringClientOptions } from "./client.js";
export { browserStatusPath, readBrowserStatuses, type BrowserExtensionState, type BrowserStatus } from "./native-host/browser-status.js";
export { inboxOf, MASTER_PASSWORD_PURPOSE, sealForKeyring, sealMasterPassword } from "./seal.js";
export * from "./protocol.js";
export { windowsServicePaths, windowsServiceInstalled, type WindowsServicePaths } from "./service/windows/paths-windows.js";
export { linuxServicePaths, linuxServiceInstalled, type LinuxServicePaths } from "./service/linux/paths-linux.js";
export { currentSid } from "./service/windows/sid-windows.js";
export { helloHere, NOT_ON_MAC, serviceInstalledHere, servicePlatform, serviceUserId, type ServicePlatform } from "./service/user.js";
export { asRecoveryKey, looksLikeRecoveryKey, newRecoveryKey } from "./service/recovery.js";
export { NO_SESSION } from "./service/remote.js";
export { atNormalPriority } from "./service/priority.js";
export { linuxResetScript, setAsideName, windowsResetScript } from "./service/reset.js";
export { realRunner } from "./run.js";
export { findFirefoxProfiles, firefoxImportRows, readFirefoxLogins, type FirefoxImportRow, type FirefoxInstall, type FirefoxProfile, type FirefoxRead } from "./import/firefox.js";
