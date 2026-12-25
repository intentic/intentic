import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";

/* INTENTIC OS'S SCREEN STOOD IN FOR ON A DEV SERVER: what the app says of itself there (src-tauri/src/os.rs `kiosk`), and of
   the machine (shell/status.rs), so the signs and the clock a system bar has can be looked at. A press on one is a link for
   the app: dropped here, where a browser would stop at asking what to open it with. */

const STATUS: IntenticOsBarStatus = {
    network: { connected: true, kind: `wifi`, name: `Harbor`, signal: 80 },
    sound: { volume: 40, muted: false, output: null },
    power: { battery: true, percent: 82, charging: false },
    updateStaged: false,
};

export const installDevOs = (): void => {
    window.__INTENTIC_DESKTOP__ = { version: `0.0.0`, installId: `dev`, update: null, osShell: true, osSettings: true, osPanels: true, frameless: true };
    window.navigation.addEventListener(`navigate`, (event) => {
        if (event.destination.url.startsWith(`intentic:`)) {
            event.preventDefault();
        }
    });
    const tell = (): void => void window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: STATUS }));
    // Said once whatever hears it is up, as the app does when asked.
    setTimeout(tell, 1000);
};
