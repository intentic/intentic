// Which of the editor's glyphs the big picture and its peeks draw each subject with (BigPictureFigure.astro,
// BigPicturePeeks.astro), so a laptop or a phone is the same glyph wherever it appears. Machines take the names the
// app's access map gives them (`MACHINE_ICONS`): a computer is `desktop`, a phone `mobile`, a browser `browsers`.
import type { BigPictureKiosk, BigPictureReach, BigPictureSandbox } from "@intentic/site-content/big-picture";
import type { DiagramGlyphName } from "../../lib/diagram-glyphs";

/** The screens a person signs in from. */
export const KIOSK_GLYPH = {
    browser: "browsers",
    desktop: "desktop",
    phone: "mobile",
    os: "screen",
} as const satisfies Record<BigPictureKiosk["id"], DiagramGlyphName>;

/** What a sandbox's agents reach. */
export const REACH_GLYPH = {
    laptop: "desktop",
    phone: "mobile",
    assistant: "home",
    server: "server",
    github: "github",
    elevenlabs: "waveform",
    drive: "google",
} as const satisfies Record<BigPictureReach["id"], DiagramGlyphName>;

/** The machine a sandbox runs on. */
export const hostGlyph = (sandbox: BigPictureSandbox): DiagramGlyphName =>
    sandbox.host.kind === "hosted" ? "cloud" : sandbox.host.laptop === true ? "desktop" : "server";
