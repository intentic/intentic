import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { toldOf, triesOf } from "./failure";

await registerExtensionMessages(extensionIdOf(manifest), messages);

it(`says a failure in the run's own sentence, and keeps its report for whoever opens it`, () => {
    expect(toldOf({ error: `Nothing was sent. The list could not be read.`, report: `GET /lists/4 answered 404` })).toEqual({
        words: `Nothing was sent. The list could not be read.`,
        report: `GET /lists/4 answered 404`,
    });
});

it(`never puts a whole investigation on the card: one written where the sentence goes is read as the report`, () => {
    const wall = `OS release workflow run https://github.com/acme/os/actions/runs/52747334564 failed in 'The desktop'. ${`34 of the 35 tests passed. `.repeat(20)}`.trim();
    const told = toldOf({ error: wall, report: `Screenshots: artifact 18248699091` });
    expect(told.words.length).toBeLessThan(80);
    expect(told.report).toBe(`${wall}\n\nScreenshots: artifact 18248699091`);
});

it(`says so when a run gave no reason`, () => {
    expect(toldOf({}).words).toBe(`The run did not say why.`);
    expect(toldOf({ error: `  ` }).words).toBe(`The run did not say why.`);
});

it(`counts the last try with the earlier ones, and says nothing of a first`, () => {
    expect([triesOf({}), triesOf({ earlier: [{ error: `a` }, { error: `b` }] })]).toEqual([undefined, 3]);
});
