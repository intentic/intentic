import type { ReachDeviceGrant } from "@intentic/sandbox-contract/schemas/sandbox-reach";
import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";

// A computer's switches as the glyph and the word or two they are drawn with wherever its access is read at a glance:
// the access map's row of glyphs (features/settings/access-map/tieStrip.ts) and the computer card's access
// (features/capabilities/connect/hosts/HostAccessFields.vue). One table, so a switch looks and reads the same in both.

const DEVICE_SWITCH_GLYPHS = {
    shell: `terminal`,
    write: `pencil`,
    screen: `screen`,
    control: `pointer`,
    sandboxes: `boxes`,
    destructive: `trash`,
    admin: `shield`,
    programs: `play`,
    // The glyphs the computer's Sound section draws its sources with (models/sandbox/audio/hearing.ts).
    hearOutput: `volume-up`,
    hearMic: `microphone`,
    // A camera the computer lends (schemas/device-camera.ts).
    seeCamera: `camera`,
    remoteView: `eye`,
    remoteControl: `pointer`,
    remoteTerminal: `terminal`,
} as const satisfies Record<ReachDeviceGrant, IconName>;

const WORDS = {
    shell: () => t(`settings.accessMap.glyph.shell`),
    write: () => t(`settings.accessMap.glyph.write`),
    screen: () => t(`settings.accessMap.glyph.screen`),
    control: () => t(`settings.accessMap.glyph.control`),
    sandboxes: () => t(`settings.accessMap.glyph.sandboxes`),
    destructive: () => t(`settings.accessMap.glyph.destructive`),
    admin: () => t(`settings.accessMap.glyph.admin`),
    programs: () => t(`settings.accessMap.glyph.programs`),
    hearOutput: () => t(`settings.accessMap.glyph.hearOutput`),
    hearMic: () => t(`settings.accessMap.glyph.hearMic`),
    seeCamera: () => t(`settings.accessMap.glyph.seeCamera`),
    remoteView: () => t(`settings.accessMap.glyph.remoteView`),
    remoteControl: () => t(`settings.accessMap.glyph.remoteControl`),
    remoteTerminal: () => t(`settings.accessMap.glyph.remoteTerminal`),
} as const satisfies Record<ReachDeviceGrant, () => string>;

const isSwitch = (key: string): key is ReachDeviceGrant => Object.hasOwn(DEVICE_SWITCH_GLYPHS, key);

/** A switch's glyph; one a newer daemon added, which this build has none for, is a plug. */
export const deviceSwitchGlyph = (key: string): IconName => (isSwitch(key) ? DEVICE_SWITCH_GLYPHS[key] : `plug`);

/** A switch in a word or two, in the reader's language; undefined for one this build cannot name. */
export const deviceSwitchWord = (key: string): string | undefined => (isSwitch(key) ? WORDS[key]() : undefined);
