import { sumOf } from "./sum";

const answer = (text: string, locale = `en`): string | undefined => sumOf(text, locale)?.shown.replaceAll(/[\u00A0\u202F]/gu, ` `);

test.each([
    [`1+1`, `2`],
    [`12*34`, `408`],
    [`2 + 3 * 4`, `14`],
    [`(2 + 3) × 4`, `20`],
    [`10 / 4`, `2.5`],
    [`10 ÷ 4 − 1`, `1.5`],
    [`2^10`, `1,024`],
    [`2^3^2`, `512`],
    [`-2^2`, `-4`],
    [`3 * -2`, `-6`],
    [`0.1 + 0.2`, `0.3`],
    [`.5 * 3`, `1.5`],
    [`1,250.50 * 2`, `2,501`],
    [`= 7 - 2`, `5`],
    [`12*34=`, `408`],
    [`1 - 1`, `0`],
    [`0 * -1`, `0`],
])(`%s is %s`, (text, value) => {
    expect(answer(text)).toBe(value);
});

test(`a part of a hundred is taken of what it stands with`, () => {
    expect([answer(`15% of 80`), answer(`15% z 80`, `pl`), answer(`80 + 15%`), answer(`80 - 15%`), answer(`80 * 15%`), answer(`5% + 3%`)]).toEqual([
        `12`,
        `12`,
        `92`,
        `68`,
        `12`,
        `0.08`,
    ]);
    expect(answer(`15 of 80`)).toBeUndefined();
});

test(`numbers are read and written as the reader writes them`, () => {
    expect([
        answer(`1,5 + 1`, `pl`),
        answer(`1.5 + 1`, `pl`),
        answer(`1.000 * 3`, `de`),
        answer(`1,000 * 3`, `en`),
        answer(`12 000 * 2`, `pl`),
    ]).toEqual([`2,5`, `2,5`, `3.000`, `3,000`, `24 000`]);
    // What is copied goes into a spreadsheet, or another sum.
    expect(sumOf(`12 000 * 2 + 0,5`, `pl`)?.plain).toBe(`24000,5`);
});

test.each([`24/7`, `7-11`, `1920x1080`, `555-1234`, `10 / 4`])(`%s may be meant as something else`, (text) => {
    expect(sumOf(text, `en`)?.sure).toBe(false);
    expect(sumOf(`=${text}`, `en`)?.sure).toBe(true);
});

test.each([
    ``, `42`, `=42`, `50%`, `+48 600 700 800`, `2026-12-29`, `29/12/2026`, `192.168.0.1/24`, `c++`, `1+`, `(1+2`, `1 2 + 3`, `1/0`, `9^999`, `vue 3 * 2`,
    `-5`, `3 + 4 apples`, `1,00,0 + 1`, `${`1+`.repeat(80)}1`,
])(`"%s" is no sum`, (text) => {
    expect(sumOf(text, `en`)).toBeUndefined();
}); // prettier-ignore
