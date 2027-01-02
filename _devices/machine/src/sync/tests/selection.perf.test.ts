import { selectChanges, type ProjectChange } from "../project/project-files.js";

test("a full bring-back list does not scan every change again for every selection", () => {
    const names = Array.from({ length: 5_000 }, (_, i) => `pkg/src/item-${i}.ts`);
    let reads = 0;
    const changes: ProjectChange[] = names.map((path) => ({
        kind: "modified",
        get path() {
            reads++;
            return path;
        },
    }));
    const { selected, unmatched } = selectChanges(changes, names.toReversed());
    const measured = reads;
    expect(unmatched).toEqual([]);
    expect(selected.map((change) => change.path)).toEqual(names);
    if (process.env["INTENTIC_PERF_PROBE"]) {
        process.stdout.write(`PERF machine-selection ${measured} ${selected.length} in input order\n`);
    } else {
        expect(measured).toBeLessThanOrEqual(35_000);
    }
});
