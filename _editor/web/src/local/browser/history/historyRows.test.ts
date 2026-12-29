import { prepareHistory } from "../../../features/browsers/omnibox/rank";
import { type HistoryDay, historyDays, historyFound, layoutOf, type TimedEntry, urlsOf, wordsOf } from "./historyRows";

// Local times, as the days are the reader's own.
const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();

const page = (url: string, title: string | undefined, ...times: number[]): TimedEntry => ({
    url,
    ...(title === undefined ? {} : { title }),
    visits: times.length,
    typed: 0,
    last: Math.max(...times),
    frecency: 1,
    ...(times.length > 1 ? { times } : {}),
});
const said = (days: readonly HistoryDay[]) =>
    days.map(({ day, rows }) => [
        new Date(day).getDate(),
        rows().map(({ latest, at: when }) => [latest.title ?? latest.url, new Date(when).getHours()]),
    ]);

const NEWS = page(`https://news.test/`, `News`, at(26, 9), at(28, 8), at(28, 20));
const DOCS = page(`https://docs.test/guide`, `Guide`, at(28, 12));
const DOCS_PLACE = page(`https://docs.test/guide#install`, `Guide`, at(27, 23), at(28, 13));
const BARE = page(`https://docs.test/Bare`, undefined, at(26, 0));

it(`has a page on every day it was seen, once, where it stood last that day`, () => {
    expect(said(historyDays(prepareHistory([NEWS, BARE])))).toEqual([
        [28, [[`News`, 20]]],
        [
            26,
            [
                [`News`, 9],
                [`https://docs.test/Bare`, 0],
            ],
        ],
    ]);
});

it(`has a page and the places in it as one, which go together`, () => {
    const days = historyDays(prepareHistory([DOCS, NEWS, DOCS_PLACE]));
    expect(said(days)).toEqual([
        [
            28,
            [
                [`News`, 20],
                [`Guide`, 13],
            ],
        ],
        [27, [[`Guide`, 23]]],
        [26, [[`News`, 9]]],
    ]);
    expect(days[0]?.rows().map(urlsOf)).toEqual([[NEWS.url], [DOCS_PLACE.url, DOCS.url]]);
});

it(`finds a page once, by words in its name or its address`, () => {
    const pages = prepareHistory([NEWS, DOCS, BARE]);
    expect(said(historyFound(pages, wordsOf(` NEWS  test`)))).toEqual([[28, [[`News`, 20]]]]);
    expect(said(historyFound(pages, wordsOf(`docs.test`)))).toEqual([
        [28, [[`Guide`, 12]]],
        [26, [[`https://docs.test/Bare`, 0]]],
    ]);
    expect(historyFound(pages, wordsOf(`guide news`))).toEqual([]);
});

it(`leaves a page with a place of another name apart, as an app that is all one address has them`, () => {
    const [mail, letter] = [page(`https://mail.test/#inbox`, `Inbox`, at(28, 9)), page(`https://mail.test/#7`, `A letter`, at(28, 10))];
    expect(said(historyDays(prepareHistory([mail, letter])))).toEqual([
        [
            28,
            [
                [`A letter`, 10],
                [`Inbox`, 9],
            ],
        ],
    ]);
});

it(`stands a day's name over its first row, and finds a row by where it is and by its number`, () => {
    // 28: two rows, 27: one, 26: one. Names are 10 tall and rows 20.
    const layout = layoutOf(historyDays(prepareHistory([DOCS, NEWS, DOCS_PLACE])), 10, 20);
    expect([layout.count, layout.total]).toEqual([4, 110]);
    expect([0, 1, 2, 3, 4].map(layout.offsetOf)).toEqual([0, 30, 50, 80, 110]);
    expect([0, 29, 30, 49, 50, 79, 80, 500].map(layout.indexAt)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect([0, 1, 2, 3, 4, -1].map((index) => layout.rowAt(index)?.latest.title)).toEqual([`News`, `Guide`, `Guide`, `News`, undefined, undefined]);
    const none = layoutOf([], 10, 20);
    expect([none.count, none.total, none.offsetOf(0), none.indexAt(5), none.rowAt(0)]).toEqual([0, 0, 0, 0, undefined]);
});
