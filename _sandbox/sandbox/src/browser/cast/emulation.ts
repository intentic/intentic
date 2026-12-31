import type { CDPSession, Page } from "playwright";
import { z } from "zod";

/* A phone on the live view (live-view.ts): the owner asks for the page they are looking at to render as a device, and
   the view puts that device on whatever page it shows until they ask for it off or close the socket. One socket's
   choice, never the browser's: the agent's own later use of the page must not find it still dressed as a phone.

   The device is CDP's device metrics (its CSS size, and `mobile` for the meta viewport and overlay scrollbars), touch
   support, and a user agent when one is given; its pixel ratio is left as the display's. It is worn at its own size,
   never shrunk: castd holds the screen at the device's size meanwhile (cast-window.ts `phone`), and the viewer's pane
   scales the picture. */

// The client's ask, read at the socket: the routes hand messages over unchecked, so this is where an emulate is checked.
const DeviceSchema = z.object({
    width: z.number().int().min(1).max(10_000),
    height: z.number().int().min(1).max(10_000),
    mobile: z.boolean(),
    userAgent: z.string().min(1).max(2_048).optional(),
});

export type Device = z.infer<typeof DeviceSchema>;

export const EmulateMessageSchema = z.object({ type: z.literal("emulate"), device: DeviceSchema.optional() });

// Dresses one page as the device. A second call replaces the first whole, user agent included: a device without one
// takes back the browser's own.
export const putPhoneOn = async (session: CDPSession, device: Device): Promise<void> => {
    await Promise.all([
        session.send("Emulation.setDeviceMetricsOverride", {
            width: device.width,
            height: device.height,
            // 0 is no override: the display's own pixel ratio, which is what the picture is taken at.
            deviceScaleFactor: 0,
            mobile: device.mobile,
        }),
        session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }),
        // An empty user agent is CDP's "no override".
        session.send("Emulation.setUserAgentOverride", { userAgent: device.userAgent ?? "" }),
    ]);
};

// Undresses it. Explicitly, never by detaching: a page keeps a session's overrides after that session has gone
// (measured on Chromium 1243, 2026-10-08). And Chromium holds one set of metrics per page whoever set them, so clearing
// the phone also cleared any size Playwright had set on the page (an agent's browser_resize): Playwright is asked to set it
// again, by way of another size first, since it skips a size it believes is already in force.
export const takePhoneOff = async (session: CDPSession, page: Page): Promise<void> => {
    await Promise.all([
        session.send("Emulation.clearDeviceMetricsOverride"),
        session.send("Emulation.setTouchEmulationEnabled", { enabled: false }),
        session.send("Emulation.setUserAgentOverride", { userAgent: "" }),
    ]);
    const viewport = page.viewportSize();
    if (viewport !== null) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height + 1 });
        await page.setViewportSize(viewport);
    }
};
