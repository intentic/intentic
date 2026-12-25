import type { WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { styles } from "./styles.js";

const sheetOf = (accent: string): string =>
    styles({ accent, position: `bottom-right` } as WebchatPublicConfig);

test(`a label on the owner's accent takes the colour that contrasts, and an accent nothing can read is the brand orange`, () => {
    expect(sheetOf(`#e47100`)).toContain(`--on-accent: #201c19`);
    expect(sheetOf(`#1a3d8f`)).toContain(`--on-accent: #ffffff`);
    expect(sheetOf(`rebeccapurple`)).toBe(sheetOf(`#e47100`));
});
