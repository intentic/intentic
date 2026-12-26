import { markSegments } from "./markSegments";

// Drawn without v-html, since this is a chat's own words: whatever is marked, the runs still read back as the text.
it.each([
    [`land and Land again`, `land`, false, [`land`, `Land`]],
    [`FROM and from`, `FROM`, true, [`FROM`]],
    [`the ui and quiet`, ` ui `, false, [`ui`]],
    [`nothing here`, `zzz`, false, []],
    [`nothing here`, ``, false, []],
])(`marks in %j what %j asks for, match case %s`, (text, needle, matchCase, marked) => {
    const runs = markSegments(text, needle, matchCase);
    expect(runs.filter(({ hit }) => hit).map((run) => run.text)).toEqual(marked);
    expect(runs.map((run) => run.text).join(``)).toBe(text);
});
