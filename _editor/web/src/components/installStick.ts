import { saveBlob } from "../lib/files/saveBlob";

/**
 * What a key file for an Intentic OS stick may say beside its key, for the installer (_hosts/os/base/stick.blood). It is
 * added here and sent to nobody: a Wi-Fi password is the reader's and the stick's.
 */
export interface StickExtras {
    readonly unattended?: true;
    /** The PC comes with a sandbox of its own unless it is told not to. */
    readonly ownSandbox?: false;
    readonly wifi?: { readonly ssid: string; readonly password: string };
}

export interface StickOptions {
    /** Whether more than one PC is installed with it. */
    readonly several: boolean;
    readonly extras: StickExtras;
}

/** Saves a key as the file the installer looks for under `name`. */
export const saveKeyFile = (name: string, key: object, extras: StickExtras): void =>
    saveBlob(new Blob([`${JSON.stringify({ ...key, ...extras })}\n`], { type: `application/json` }), name);
