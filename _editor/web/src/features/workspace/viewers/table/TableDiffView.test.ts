import "@intentic/testing/dom";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";
import type { Sheet } from "../../../../models/workspace/viewers/delimitedSheet";
import { type SheetDiff, tableDiff } from "./tableDiff";
import type { TableDiffArgs } from "./tableDiffClient";

// Answered at once, as a small pair is; a test standing in for the worker holds one answer back instead.
const diffTables = jest.fn<(args: TableDiffArgs) => SheetDiff[] | Promise<SheetDiff[]>>(({ before, after }) => tableDiff(before, after));
jest.doMock(`./tableDiffClient`, () => ({ diffTables }));

const { default: TableDiffView } = await import(`./TableDiffView.vue`);
const mount = mounting();

const prices = (cost: string): Sheet[] => [{ name: `Prices`, rows: [[`Item`, `Cost`], [`Bread`, cost]] }];

it(`draws a changed cell as what it was and what it became, never the answer to a pair it has moved on from`, async () => {
    const after = ref(prices(`stale`));
    const counts: number[] = [];
    let answerStale: (() => void) | undefined;
    diffTables.mockImplementationOnce(({ before, after: to }) => new Promise((resolve) => (answerStale = () => resolve(tableDiff(before, to)))));
    const element = mount({ render: () => h(TableDiffView, { before: prices(`2`), after: after.value, onChanged: (count: number) => counts.push(count) }) });
    await nextTick();
    after.value = prices(`3`);
    await nextTick();
    answerStale?.();
    await new Promise((settle) => setTimeout(settle, 0));

    expect([element.querySelector(`del`)?.textContent, element.querySelector(`ins`)?.textContent, counts]).toEqual([`2`, `3`, [1]]);
});
