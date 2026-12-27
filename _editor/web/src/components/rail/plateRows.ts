// Rows of sandbox plates (SandboxPlate.vue) as even as they can be, so none is left with one of them: 8 stand as 4 and 4,
// not as 7 and 1.
const MOST_IN_A_ROW = 7;
const PLATE_REM = 7.5;

/** How wide the wrapping row that holds `count` plates is. */
export const plateRowsWidth = (count: number): string => {
    const rows = Math.max(Math.ceil(count / MOST_IN_A_ROW), 1);
    return `${Math.ceil(count / rows) * PLATE_REM}rem`;
};
