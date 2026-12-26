import type { IntenticOsSettingsSection } from "@intentic/sandbox-contract/schemas/intentic-os";
import { desktopApp, openDesktopLink } from "./desktop";

// WHAT A PAGE IS TOLD OF INTENTIC OS, as the app says it before the page loads (its windows/scripts.rs), for any part that
// must know where it is drawn. What the screen itself draws is the OS's own layer (shell/os/), which nothing below it names.

/** Whether this page is on Intentic OS's screen: the app is the whole of it, and there is no other program to go to. */
export const onOsScreen = (): boolean => desktopApp()?.osScreen === true;

/** Whether this page draws the bar of that screen: Intentic Browser's strip there, over the browser and This computer. */
export const drawsOsBar = (): boolean => desktopApp()?.osShell === true;

/** Whether the app has System settings (its windows/system_settings.rs): this computer's own, in a window of the app's over
 *  whatever is on screen, since a page can run none of them. */
export const hasSystemSettings = (): boolean => desktopApp()?.osSettings === true;

/** Opens them at `section` when given, else wherever they are open or at their first. */
export const openSystemSettings = (section?: IntenticOsSettingsSection): void =>
    openDesktopLink(
        `intentic://shell?${new URLSearchParams(section === undefined ? { open: `settings` } : { open: `settings`, at: section }).toString()}`,
    );
