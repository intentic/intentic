import { configSchema, type Config } from "../config.js";
import { reviewCodeFor, reviewCodeProblem } from "./review-code.js";

const configWith = (signIn: { reviewEmail?: string; reviewCode?: string }): Config =>
    configSchema.parse({
        database: { url: `postgres://x` },
        betterAuth: { secret: `s` },
        webOrigin: `https://app.test`,
        admin: { emails: `ops@intentic.test, Artur@Intentic.test` },
        hosted: { canaryEmail: `canary@intentic.test` },
        signIn,
        log: { level: `silent`, pretty: `false` },
    });

describe(`the store reviewer's standing code`, () => {
    it(`belongs to the one address named, however it is cased, and to no other`, () => {
        const config = configWith({ reviewEmail: `Review@Intentic.test`, reviewCode: `048213` });
        expect(reviewCodeProblem(config)).toBeUndefined();
        expect(reviewCodeFor(config, ` review@intentic.test `)).toBe(`048213`);
        expect(reviewCodeFor(config, `ada@example.org`)).toBeUndefined();
        expect(reviewCodeFor(config, ``)).toBeUndefined();
    });

    it(`is nobody's while unset, and that is no problem to report`, () => {
        expect(reviewCodeProblem(configWith({}))).toBeUndefined();
        expect(reviewCodeFor(configWith({}), ``)).toBeUndefined();
    });

    it.each([
        [`the code without the address`, { reviewCode: `048213` }, ``],
        [`the address without the code`, { reviewEmail: `review@intentic.test` }, `review@intentic.test`],
        [`a code the form cannot take`, { reviewEmail: `review@intentic.test`, reviewCode: `letmein` }, `review@intentic.test`],
        [`an operator's address`, { reviewEmail: `artur@intentic.test`, reviewCode: `048213` }, `artur@intentic.test`],
        [`the canary's address`, { reviewEmail: `canary@intentic.test`, reviewCode: `048213` }, `canary@intentic.test`],
    ])(`is refused, and said at boot, for %s`, (_case, signIn, email) => {
        const config = configWith(signIn);
        expect(reviewCodeProblem(config)).toEqual(expect.any(String));
        expect(reviewCodeFor(config, email)).toBeUndefined();
    });
});
