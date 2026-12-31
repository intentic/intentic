import { tokens } from "./theme.js";

test(`a label on the owner's accent takes the colour that contrasts, and an accent nothing can read is the brand orange`, () => {
    expect(tokens({ accent: `#e47100` })).toContain(`--visitor-chat-on-accent,#201c19)`);
    expect(tokens({ accent: `#1a3d8f` })).toContain(`--visitor-chat-on-accent,#ffffff)`);
    expect(tokens({ accent: `rebeccapurple` })).toBe(tokens({ accent: `#e47100` }));
});
