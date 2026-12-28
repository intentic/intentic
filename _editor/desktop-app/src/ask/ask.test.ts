import { askView } from "./ask";

it(`a question names what it is about, and what a yes hands over where its title does not`, () => {
    const open = askView({ about: `open`, path: `/home/ada/taxes.pdf`, isFolder: false });
    expect(open.names).toEqual([`/home/ada/taxes.pdf`]);
    expect(open.outcome).toBeUndefined();
    expect(askView({ about: `open`, path: `/home/ada`, isFolder: true }).title).not.toBe(open.title);
    expect(askView({ about: `control`, host: `lab-abc.intentic.app` })).toMatchObject({
        names: [`lab-abc.intentic.app`],
        outcome: expect.any(String),
    });
});

it(`a sandbox without a name or a folder is asked about all the same`, () => {
    expect(askView({ about: `setUp`, name: null, syncDir: null }).names).toEqual([]);
    expect(askView({ about: `setUp`, name: `shop`, syncDir: `~/shop` }).names).toEqual([`shop`, `~/shop`]);
});
