import { sitesOnTab } from "./tabSites";

const gone = (host: string) => ({ host, url: `https://${host}/`, title: host });
const names = (hosts: readonly string[], isFilled = true): string[] => sitesOnTab(hosts.map(gone), isFilled).map(({ name }) => name);

it(`gives way to the sites a person goes to, one by one`, () => {
    expect(names([])).toHaveLength(6);
    expect(names([`youtube.com`, `news.test`])).toEqual([`youtube.com`, `news.test`, `Gmail`, `WhatsApp`, `Google Maps`, `Wikipedia`]);
    const own = Array.from({ length: 7 }, (_, at) => `${at}.test`);
    expect(names(own)).toEqual(own);
    expect(names([], false)).toEqual([]);
});
