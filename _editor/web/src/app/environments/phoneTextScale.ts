import { embedded } from "./nativeApp";

// Inside the Android app every font is drawn larger by the phone's own font size, after the page has worked its sizes out,
// and nothing in CSS says by how much. Words sized to fill a width need it, or they run past that width: read once, off a
// line of a known size. Anywhere else a font is drawn as asked, and nothing is measured.
let scale: number | undefined;

const measured = (): number => {
    const line = document.createElement(`span`);
    line.textContent = `0`;
    line.style.cssText = `position:absolute;visibility:hidden;font-size:100px;line-height:1`;
    document.body.append(line);
    const height = line.offsetHeight;
    line.remove();
    return height === 0 ? 1 : height / 100;
};

/** How much larger than asked the phone draws every font: 1 at its normal size, and outside the app. */
export const phoneTextScale = (): number => (embedded() ? (scale ??= measured()) : 1);
