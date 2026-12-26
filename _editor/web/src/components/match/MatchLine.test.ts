import "@intentic/testing/dom";
import { mounting } from "../../testing/mounting";
// The marking helper lives beside the filter, which reaches the app shell and its media queries on import.
import MatchLine from "./MatchLine.vue";

const mount = mounting();

it(`says whose words matched, and draws chat text that looks like markup as text`, () => {
    const host = mount(MatchLine, { snippet: { text: `<img src=x onerror=alert(1)>`, speaker: `agent` }, needle: `img` });
    expect(host.querySelector(`img`)).toBeNull();
    expect(host.textContent).toBe(`Agent:<img src=x onerror=alert(1)>`);
});
