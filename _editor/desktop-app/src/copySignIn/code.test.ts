import { caretAfter, codeOf, shownCode } from "./code";

describe(`the sign-in code as it is typed`, () => {
    it(`reads the code out of what was typed or pasted, and no further than its ten characters`, () => {
        expect(codeOf(` 7k3qp-x9m2d\n`)).toBe(`7K3QPX9M2D`);
        expect(codeOf(`7K3QP-X9M2D-AGAIN`)).toBe(`7K3QPX9M2D`);
    });

    it(`shows it in the terminal's two fives, the dash only once there is something after it`, () => {
        expect(shownCode(`7K3QP`)).toBe(`7K3QP`);
        expect(shownCode(`7K3QPX`)).toBe(`7K3QP-X`);
        expect(shownCode(codeOf(`7K3QP-`))).toBe(`7K3QP`);
    });

    it(`keeps the caret beside the character it stood after, over the dash too`, () => {
        expect(caretAfter(`7K3`)).toBe(3);
        expect(caretAfter(`7K3QPX`)).toBe(7);
        expect(caretAfter(`7K3QP-X9`)).toBe(8);
    });
});
