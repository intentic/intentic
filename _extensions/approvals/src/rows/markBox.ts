// A mark's box at the app's base zoom, as <BrandMark> sizes itself: in plain pixels a glyph or a face came out a tenth
// smaller than the brand beside it, and the titles of one list started in two columns.
export const markBox = (px: number): { readonly width: string; readonly height: string } => {
    const length = `calc(${px}px * var(--ui-base, 1))`;
    return { width: length, height: length };
};
