import { ImageDataUrlSchema } from "@intentic/api-contract";
import { LOGO_ICONS, logoStyleImage, readLogoStyle } from "@intentic/ui";

it.each([...LOGO_ICONS])(`stores and restores %s through the existing sandbox image contract`, (icon) => {
    const style = { icon, color: `#e07400` };
    const image = logoStyleImage(style);
    expect(ImageDataUrlSchema.parse(image)).toBe(image);
    expect(readLogoStyle(image)).toEqual(style);
    expect(decodeURIComponent(image)).not.toContain(`<rect width="64" height="64" rx="14"`);
});

it.each([
    null,
    undefined,
    `data:image/webp;base64,UPLOADED`,
    `data:image/svg+xml,%`,
    `data:image/svg+xml,${encodeURIComponent(`<svg data-intentic-logo="missing:#123456"/>`)}`,
    `data:image/svg+xml,${encodeURIComponent(`<svg data-intentic-logo="box:red"/>`)}`,
    // A glyph the picker offered before 2026-12-16 and no longer does: its saved picture stands as it is.
    `data:image/svg+xml,${encodeURIComponent(`<svg data-intentic-logo="moon:#123456"/>`)}`,
])(`does not treat a custom, malformed or retired image as a preset: %s`, (image) => {
    expect(readLogoStyle(image)).toBeUndefined();
});
