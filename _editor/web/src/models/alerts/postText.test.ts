import { postParagraphs } from "./postText";

const POST = `https://x.com/swyx/status/1`;

describe(`a post's words`, () => {
    it(`open the names, tags and addresses X opens, and leave the sentence's own marks out of them`, () => {
        expect(postParagraphs(`btw @iclr_conf tix (see https://iclr.cc/2027). #ml is #1`, POST)).toEqual([
            [
                { text: `btw ` },
                { text: `@iclr_conf`, href: `https://x.com/iclr_conf` },
                { text: ` tix (see ` },
                { text: `https://iclr.cc/2027`, href: `https://iclr.cc/2027` },
                { text: `). ` },
                { text: `#ml`, href: `https://x.com/hashtag/ml` },
                { text: ` is #1` },
            ],
        ]);
    });

    it(`send nobody to X for a name written somewhere else, or for an address with an @ in it`, () => {
        expect(postParagraphs(`ask @anna or anna@acme.com`, `https://acme.slack.com/1`)).toEqual([[{ text: `ask @anna or anna@acme.com` }]]);
        expect(postParagraphs(`mail anna@acme.com`, POST)).toEqual([[{ text: `mail anna@acme.com` }]]);
    });

    it(`come by paragraph, line breaks inside one kept and blank lines between two gone`, () => {
        expect(postParagraphs(`\none\nstill one\n\n \n\ntwo\n`)).toEqual([[{ text: `one\nstill one` }], [{ text: `two` }]]);
        expect(postParagraphs(`  `)).toEqual([]);
    });
});
