import { SANDBOX_SEGMENT } from "@intentic/sandbox-contract/app-routes";

// THE ADDRESSES OF WHAT STANDS IN A WINDOW OR A TAB OF ITS OWN, with nothing of the sandbox around it. Apart from links.ts,
// which reads the routes and the sandboxes listed: Intentic Browser's own page builds these too, and has neither.

/** A computer's screen in a window of its own, of one sandbox (ScreenWindow.vue), its sandbox as an address writes it. */
export const screenWindowPath = (segment: string): string => `/${SANDBOX_SEGMENT}/${encodeURIComponent(segment)}/floating/screen`;

/** A sandbox's files in the one tab Intentic Browser has for them, on `folder` of them (lib/routes/placeTab.ts). */
export const filesTabPath = (segment: string, folder = ``): string => {
    const inside = folder === `` ? `` : `/${folder.split(`/`).map(encodeURIComponent).join(`/`)}`;
    return `/${SANDBOX_SEGMENT}/${encodeURIComponent(segment)}/floating/files${inside}`;
};

/** A sandbox's contacts in the one tab Intentic Browser has for them, on the conversation with `contact` (lib/routes/placeTab.ts). */
export const contactsTabPath = (segment: string, contact = ``): string =>
    `/${SANDBOX_SEGMENT}/${encodeURIComponent(segment)}/floating/contacts${contact === `` ? `` : `/${encodeURIComponent(contact)}`}`;

/** A sandbox's assistant with nothing around it, which Intentic OS has on its desktop (the app's browser/room.rs). */
export const assistantTabPath = (segment: string): string => `/${SANDBOX_SEGMENT}/${encodeURIComponent(segment)}/floating/assistant`;

/** An app's window on a sandbox's desktop, or that desktop, with nothing around it (AppWindow.vue). */
export const appWindowPath = (segment: string, query: Readonly<Record<string, string>> = {}): string => {
    const asked = new URLSearchParams(query).toString();
    return `/${SANDBOX_SEGMENT}/${encodeURIComponent(segment)}/floating/app${asked === `` ? `` : `?${asked}`}`;
};
