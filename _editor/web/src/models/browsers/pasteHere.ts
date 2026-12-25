import { clipboardOf } from "@intentic/ui/clipboard";
import { nativePastes, tellNative } from "../../app/environments/nativeApp";
import type { PasteEvent } from "./inputSink";
import type { StageField } from "./stageField";

/** Pastes this device's clipboard into a live picture from a press rather than a chord, or answers false where the
 *  browser would not hand it over. In the Android app the app does it, into the field with the focus, since its WebView
 *  never lets a page read the clipboard. */
export const pasteHere = async (field: StageField, paste: (event: PasteEvent) => void): Promise<boolean> => {
    if (nativePastes()) {
        field.focus();
        return tellNative({ kind: `paste` });
    }
    try {
        const text = await clipboardOf(field.sinkEl.value).readText();
        paste({ clipboardData: { getData: (format) => (format === `text/plain` ? text : ``) }, preventDefault: () => undefined });
        return true;
    } catch {
        // allow(silent-catch): refused by the person or the browser, which the caller says.
        return false;
    }
};
