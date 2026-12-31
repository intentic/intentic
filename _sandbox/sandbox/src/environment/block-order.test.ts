import { type OverlayStep, orderAfter } from "./block-order.js";

/* The order an overlay's steps are laid out in, against the build a container already has. */

const step = (body: string, custom: boolean): OverlayStep => ({ custom, name: custom ? body : "", body, hash: `h-${body}` });
const VPN = step("vpn", false);
const WINE = step("wine", false);
const FFMPEG = step("ffmpeg", true);
const GIMP = step("gimp", true);
const built = (...steps: OverlayStep[]) => steps.map(({ name, hash }) => ({ name, hash }));
const bodies = (steps: readonly OverlayStep[]): string[] => steps.map(({ body }) => body);

test.each<[string, OverlayStep[], OverlayStep[], string[]]>([
    ["as listed where nothing is built", [], [VPN, WINE, FFMPEG], ["vpn", "wine", "ffmpeg"]],
    ["an extension's fragment after the app the build has", [VPN, FFMPEG], [VPN, WINE, FFMPEG], ["vpn", "ffmpeg", "wine"]],
    ["what is new in the listed order among itself", [FFMPEG], [VPN, WINE, FFMPEG, GIMP], ["ffmpeg", "vpn", "wine", "gimp"]],
    ["the build's own order while nothing changes", [FFMPEG, WINE, GIMP], [WINE, FFMPEG, GIMP], ["ffmpeg", "wine", "gimp"]],
    // Everything from the missing step up is built again anyway, so the order goes back to the plain one.
    ["as listed once a step the build has is gone or changed", [FFMPEG, WINE, GIMP], [VPN, WINE, GIMP], ["vpn", "wine", "gimp"]],
    // A step may need the one its author put before it.
    ["as listed where the owner put a new step before one the build has", [GIMP], [WINE, FFMPEG, GIMP], ["wine", "ffmpeg", "gimp"]],
])("%s", (_what, had, listed, expected) => {
    expect(bodies(orderAfter(built(...had), listed))).toEqual(expected);
});

test("steps that read the same are each placed once", () => {
    const twin = { ...FFMPEG, custom: false, name: "" };
    expect(orderAfter(built(FFMPEG), [twin, FFMPEG])).toHaveLength(2);
});
