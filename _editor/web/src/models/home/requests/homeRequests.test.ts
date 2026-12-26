import type { ChatMessage } from "../../conversations/transcript/transcript";
import { homeRequests, requestsShown, type StartedWork } from "./homeRequests";

let nextId = 0;
const said = (text: string, sentAt: number, more: Partial<ChatMessage> = {}): ChatMessage => ({ id: ++nextId, role: `user`, text, sentAt, messageId: `m-${sentAt}`, ...more });
const answered = (text: string, openedAt: number): ChatMessage => ({ id: ++nextId, role: `assistant`, text, openedAt });
const reported = (child: string, openedAt: number): ChatMessage => ({
    id: ++nextId,
    role: `notice`,
    text: ``,
    openedAt,
    agentWords: { kind: `child`, from: child, sent: `` },
});
const started = (id: string, startedAt: number): StartedWork => ({ id, startedAt, words: `Do ${id}` });
const read = (rows: ChatMessage[], work: StartedWork[] = []) =>
    homeRequests(rows, work).map(({ words, reply, work: ids, newest }) => ({ words, reply, work: ids, newest }));

test(`a request keeps the subagents of its own turns, and the assistant's latest words on it`, () => {
    expect(read([said(`French in both`, 10), answered(`Starting both.`, 11), said(`What's on Saturday?`, 20), answered(`A birthday.`, 21)], [started(`b`, 13), started(`a`, 12)])).toEqual([
        { words: `French in both`, reply: `Starting both.`, work: [`a`, `b`], newest: false },
        { words: `What's on Saturday?`, reply: `A birthday.`, work: [], newest: true },
    ]);
});

test(`a report goes on with the request its subagent was started for, and what that turn starts belongs there too`, () => {
    const rows = [said(`French in both`, 10), said(`What's on Saturday?`, 20), answered(`A birthday.`, 21), reported(`a`, 30), answered(`French is in the first.`, 31)];
    expect(read(rows, [started(`a`, 12), started(`c`, 32)])).toEqual([
        { words: `French in both`, reply: `French is in the first.`, work: [`a`, `c`], newest: true },
        { words: `What's on Saturday?`, reply: `A birthday.`, work: [], newest: false },
    ]);
});

test(`a bare "go on" is no request of its own, and a subagent from before the record read here stands as one`, () => {
    expect(read([said(`Fix the footer`, 10), said(`go on`, 20), answered(`Fixed.`, 21)], [started(`old`, 5)])).toEqual([
        { words: `Do old`, reply: undefined, work: [`old`], newest: false },
        { words: `Fix the footer`, reply: `Fixed.`, work: [], newest: true },
    ]);
});

test(`every open request is shown whatever its age, with the newest few finished`, () => {
    const all = homeRequests([1, 2, 3, 4, 5, 6].map((at) => said(`ask ${at}`, at)), []);
    const { shown, more } = requestsShown(all, (request) => request.at === 1);
    expect(shown.map((request) => request.at)).toEqual([1, 4, 5, 6]);
    expect(more).toBe(true);
    expect(requestsShown(all.slice(0, 2), () => false).more).toBe(false);
});
