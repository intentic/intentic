import { useDevice } from "@intentic/ui";
import { numberPreference } from "@intentic/ui/preference";

// The terminal's text size, in app pixels. A phone's fits about 50 columns, and most output is written for 80 or more:
// two fingers make it smaller to see a table whole, or bigger to read. Kept on this device, for touch screens alone, so
// a size pinched on a phone never reaches a desktop's terminal.

export const TERMINAL_FONT_PX = 12;
// 80 columns on a phone held upright, and about 30.
const SMALLEST_PX = 7;
const LARGEST_PX = 20;

const clamp = (px: number): number => Math.min(LARGEST_PX, Math.max(SMALLEST_PX, Math.round(px)));

const touchFont = numberPreference(`ui-terminal-touch-font`, clamp, () => TERMINAL_FONT_PX);

export const terminalFontPx = (): number => (useDevice().coarse.value ? touchFont.value : TERMINAL_FONT_PX);

export const setTerminalFontPx = (px: number): void => {
    touchFont.value = clamp(px);
};
