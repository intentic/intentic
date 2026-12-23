import { desktopApp } from "../desktop";

// What the desktop app connects to a sandbox from a card there: this computer as a device, and the browser it brings.

// Whether this app runs a device's pairing on this computer itself (`intentic://device-pair`); false in a browser and in
// a build from before it.
export const desktopPairsDevices = (): boolean => desktopApp()?.devicePair === true;

// Connects THIS computer to the sandbox at `url` as a device, with the single-use pairing a device's card just minted:
// the card's one-liner, run by the app with nothing to paste. The app hears it only from its own window.
export const desktopDevicePairLink = (url: string, pair: string): string => `intentic://device-pair?${new URLSearchParams({ url, pair }).toString()}`;

// Whether this app has a browser of its own that lets a sandbox's agents in (`intentic://browser-pair`); false in a browser
// and in a build from before it.
export const desktopPairsBrowser = (): boolean => desktopApp()?.browserPair === true;

// Asks the reader, in Intentic Browser on THIS computer, to let the agents of the sandbox behind `code` in: the pairing
// code its card hands the extension. `sandbox` is what this page calls it, which the app opens it by later.
export const desktopBrowserPairLink = (code: string, sandbox?: string): string =>
    `intentic://browser-pair?${new URLSearchParams(sandbox === undefined ? { code } : { code, sandbox }).toString()}`;
