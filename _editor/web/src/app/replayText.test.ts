import "@intentic/testing/dom";
import { registerCatalog } from "@intentic/ui/i18n";
import { maskText, scrubDiagnostic } from "./replayText";

// The interface's own wording, as a real catalog registers it: what a replay may show. The two forms of `files` render as
// written; the link cannot, so it must not count as words we wrote. The rest are our sentences around values.
await registerCatalog({
    namespace: `probe`,
    base: {
        save: `Save`,
        files: `no file | one file`,
        count: `{n} changed`,
        again: `@:probe.save again`,
        spaced: `Open   the\n menu`,
        press: `Fix the above, then press "{button}" again.`,
        installing: `Installing {what} on this device`,
        joined: `{a} and {b}`,
        slotted: `Starts your sandbox in {docker}, no inbound ports`,
        deleting: `Probe forgets {name} for good?`,
        updating: `Probe moves to {version} now`,
        booting: `Probe boots: {step}`,
    },
    load: () => Promise.reject(new Error(`unused`)),
});

const element = (html: string, selector: string): Element => {
    const host = document.createElement(`div`);
    host.innerHTML = html;
    return host.querySelector(selector)!;
};

// What a masked value must look like: not one character of it left, whatever it was.
const blank = (value: string): string => value.replace(/\S/g, `*`);

// Each text and what a replay shows of it.
it.each([
    // Our own wording, compared as words with the whitespace of the template around it kept.
    [`Save`, `Save`],
    [`  Save\n`, `  Save\n`],
    [`Open the menu`, `Open the menu`],
    [`one file`, `one file`],
    [` · `, ` · `],
    [`intentic`, `intentic`],
    // Anyone else's, a message that only links to ours, and one whose placeholder never filled.
    [`src/checkout.ts`, `***************`],
    [`Save the plan`, `**** *** ****`],
    [` a  b `, ` *  * `],
    [`Save again`, `**** *****`],
    // Our sentence around a value: the wording stays and the value is judged by what its placeholder is for.
    [`3 changed`, `3 changed`],
    [`src/a.ts changed`, `******** changed`],
    [`Save changed`, `**** changed`],
    [`Installing my-laptop on this device`, `Installing ********* on this device`],
    [`Probe forgets Save for good?`, `Probe forgets **** for good?`],
    [`Probe moves to 2.5.1 now`, `Probe moves to 2.5.1 now`],
    [`Probe moves to my-fork now`, `Probe moves to ******* now`],
    [`Probe boots: pulling the image`, `Probe boots: pulling the image`],
    [`Probe boots: reading /home/grace`, `Probe boots: reading ***********`],
    [`Fix the above, then press "Save" again.`, `Fix the above, then press "Save" again.`],
    [`Fix the above, then press "Grace" again.`, `Fix the above, then press "*****" again.`],
    // The pieces an `<i18n-t>` renders between its slots.
    [` , no inbound ports`, ` , no inbound ports`],
    // "{a} and {b}" would match anybody's sentence and keep its "and".
    [`cats and dogs`, `**** *** ****`],
    [`Save · src/a.ts · 3 changed`, `Save · ******** · 3 changed`],
])(`shows %j as %j`, (text, shown) => {
    expect(maskText(text)).toBe(shown);
});

describe(`a quantity standing alone`, () => {
    it(`keeps a count, a share, a size, a duration and a step`, () => {
        for (const quantity of [`3`, `42%`, `1.5 GB`, `1024 MB`, `12 h`, `about 3 min left`, `2 hours ago`, `4 / 10`, `1h 20m`, `1,234`, `(7)`]) {
            expect(maskText(quantity)).toBe(quantity);
        }
    });

    // Every one of these is a number someone could be identified or reached by.
    it(`does not take a PIN, a year, a postcode, a phone number, an address or a card for a quantity`, () => {
        // Built rather than written out, so neither reads as anybody's.
        const phone = [`+48`, `600`, `700`, `800`].join(` `);
        const card = `4111 `.repeat(4).trim();
        for (const value of [`4829`, `2026`, `12345`, `00-950`, `555 1234`, phone, `10.0.0.1`, card, `15:04`]) {
            expect(maskText(value)).toBe(blank(value));
        }
    });
});

describe(`where it sits`, () => {
    it(`keeps nothing inside code, where commands carry setup codes`, () => {
        expect(maskText(`3`, element(`<pre><span>x</span></pre>`, `span`))).toBe(`*`);
        expect(maskText(`3 changed`, element(`<code>x</code>`, `code`))).toBe(`* *******`);
    });

    it(`keeps the words of what a machine reported, and stars what names someone`, () => {
        const report = element(`<ul data-replay="diagnostic"><li><span>x</span></li></ul>`, `span`);
        expect(maskText(`the network broke, see C:\\Users\\grace\\log.txt`, report)).toBe(
            `the network broke, see ${blank(`C:\\Users\\grace\\log.txt`)}`,
        );
    });
});

describe(`what a machine's report keeps`, () => {
    // The report that left a user retrying for eleven minutes (2026-10-04), shortened: every word of it must survive.
    it(`keeps a setup failure readable`, () => {
        const said =
            `ghcr.io/intentic/sandbox:stable did not finish downloading in 3 attempts. The registry answered and the transfer broke, ` +
            `re-run when it is steadier. Docker said: Error response from daemon: error from registry: denied. Run 'docker logout ghcr.io' ` +
            `or see https://docs.docker.com/engine/.`;
        expect(scrubDiagnostic(said)).toBe(said);
    });

    it(`stars an email, a path, an address, a hostname and an identifier`, () => {
        expect(scrubDiagnostic(`mailed grace@example.com about /home/grace/.docker/config.json`)).toBe(
            `mailed ${blank(`grace@example.com`)} about ${blank(`/home/grace/.docker/config.json`)}`,
        );
        expect(scrubDiagnostic(`could not reach https://my-box.intentic.dev/health or my-box.intentic.dev.`)).toBe(
            `could not reach ${blank(`https://my-box.intentic.dev/health`)} or ${blank(`my-box.intentic.dev`)}.`,
        );
        expect(scrubDiagnostic(`daemon at 192.168.1.20:2375 refused`)).toBe(`daemon at ***************** refused`);
        expect(scrubDiagnostic(`container 'intentic-workspace-runner-omen' exited`)).toBe(
            `container '${blank(`intentic-workspace-runner-omen`)}' exited`,
        );
        expect(scrubDiagnostic(`token ghp_0123456789abcdefghijABCDEFGHIJ is stale`)).toBe(
            `token ${blank(`ghp_0123456789abcdefghijABCDEFGHIJ`)} is stale`,
        );
    });
});
