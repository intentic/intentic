import { parseXml } from "../check/xml-tree.js";
import { ACCENTS } from "./docx-math-symbols.js";
import { ommlToLatex, withEquationsAsLatex } from "./docx-math.js";

// The cases of markitdown's tests/test_docx_math.py, test_docx_omml.py, test_docx_math_symbols.py and
// test_docx_math_accents.py (MIT, Copyright (c) Microsoft Corporation), against this port, plus the objects those
// tests leave out.

const MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const latex = (inner: string): string => ommlToLatex(parseXml(`<m:oMath xmlns:m="${MATH}">${inner}</m:oMath>`));
const run = (text: string): string => `<m:r><m:t>${text}</m:t></m:r>`;
const e = (text: string): string => `<m:e>${run(text)}</m:e>`;
const accent = (char: string): string => `<m:acc><m:accPr><m:chr m:val="${char}"/></m:accPr>${e("x")}</m:acc>`;
const func = (...nameRuns: string[]): string => `<m:func><m:fName>${nameRuns.map(run).join("")}</m:fName>${e("x")}</m:func>`;
const fraction = (type: string): string => `<m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${run("a")}</m:num><m:den>${run("b")}</m:den></m:f>`;

test.each([
    ["a known function", func("log"), "\\log(x)"],
    ["an unknown function Word split across runs", func("custom", "Func"), "\\operatorname{customFunc}(x)"],
    ["a run without text, which does not cost its neighbours", `<m:sSub>${e("l")}<m:sub><m:r><m:rPr/></m:r>${run("1")}</m:sub></m:sSub>`, "l_{1}"],
    ["an arrow accent", accent("⃖"), "\\overleftarrow{x}"],
    ["a caron", accent("̌"), "\\check{x}"],
    ["a fraction with no type", `<m:f><m:num>${run("a")}</m:num><m:den>${run("b")}</m:den></m:f>`, "\\frac{a}{b}"],
    ["a linear fraction", fraction("lin"), "{a}/{b}"],
    ["a skewed fraction", fraction("skw"), "^{a}/_{b}"],
    ["a fraction with no bar", fraction("noBar"), "\\genfrac{}{}{0pt}{}{a}{b}"],
    ["scripts", `<m:sSubSup>${e("x")}<m:sub>${run("i")}</m:sub><m:sup>${run("-6")}</m:sup></m:sSubSup>`, "x_{i}^{-6}"],
    ["a square root", `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${e("x")}</m:rad>`, "\\sqrt{x}"],
    ["a cube root", `<m:rad><m:deg>${run("3")}</m:deg>${e("x")}</m:rad>`, "\\sqrt[3]{x}"],
    ["a sum", `<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("n")}</m:sup>${e("x")}</m:nary>`, "\\sum_{i=1}^{n}x"],
    // Word leaves out m:chr for its default operator, the integral; a letter after it must not extend its name.
    ["the default operator", `<m:nary><m:naryPr/>${e("f")}</m:nary>`, "\\int f"],
    ["a delimiter with one side empty", `<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val=""/></m:dPr>${e("0,1")}</m:d>`, "\\left[0,1\\right."],
    ["a delimiter's every argument", `<m:d><m:dPr><m:sepChr m:val=","/></m:dPr>${e("a")}${e("b")}</m:d>`, "\\left(a,b\\right)"],
    ["a limit", `<m:limLow>${e("lim")}<m:lim>${run("n→∞")}</m:lim></m:limLow>`, "\\lim_{n\\to \\infty }"],
    ["a lower limit under anything else", `<m:limLow>${e("x")}<m:lim>${run("k")}</m:lim></m:limLow>`, "\\underset{k}{x}"],
    ["a matrix", `<m:m><m:mr>${e("a")}${e("b")}</m:mr><m:mr>${e("c")}${e("d")}</m:mr></m:m>`, "\\begin{matrix}a&b\\\\c&d\\end{matrix}"],
    ["an equation array", `<m:eqArr>${e("x=1")}${e("y=2")}</m:eqArr>`, "\\begin{array}{c}x=1\\\\y=2\\end{array}"],
    ["LaTeX's own syntax characters, escaped once", run("50% of $x_1 \\_c"), "50\\% of \\$x\\_1 \\_c"],
])("%s", (_, omml, expected) => {
    expect(latex(omml)).toBe(expected);
});

test("every accent is a bare macro, so none can unbalance the braces it is applied with", () => {
    expect([...ACCENTS.values()].filter((macro) => !/^\\[a-z]+$/i.test(macro))).toEqual([]);
});

test("every math italic Latin letter, h at U+210E included, reads as plain ASCII", () => {
    const italics = (first: number): string => Array.from({ length: 26 }, (_, index) => String.fromCodePoint(first + index)).join("");
    expect(latex(run(italics(0x1d434)))).toBe("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    expect(latex(run(italics(0x1d44e).replace(String.fromCodePoint(0x1d455), "ℎ")))).toBe("abcdefghijklmnopqrstuvwxyz");
});

test("each equation of a display paragraph becomes $$…$$ inside that paragraph, a line break between them, under the document's own prefixes", () => {
    const xml = `<w:document xmlns:w="${WORD}" xmlns:mm="${MATH}"><w:body><w:p><mm:oMathPara><mm:oMathParaPr/><mm:oMath><mm:r><mm:t>a</mm:t></mm:r></mm:oMath><mm:oMath><mm:r><mm:t>b&lt;c</mm:t></mm:r></mm:oMath></mm:oMathPara></w:p></w:body></w:document>`;
    const { xml: rewritten, equations } = withEquationsAsLatex(xml);
    expect(equations).toBe(2);
    expect(rewritten).toContain('<w:p><w:r><w:t xml:space="preserve">$$a$$</w:t></w:r><w:r><w:br/></w:r><w:r><w:t xml:space="preserve">$$b&lt;c$$</w:t></w:r></w:p>');
});

test("a part with no Office Math comes back as it was", () => {
    const plain = `<w:document xmlns:w="${WORD}"><w:body><w:p><w:r><w:t>m=1</w:t></w:r></w:p></w:body></w:document>`;
    expect(withEquationsAsLatex(plain)).toEqual({ xml: plain, equations: 0 });
});
