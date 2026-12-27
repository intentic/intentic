import { type BatteryLevel, batteryNews } from "./batteryNotice";

const at = (percent: number | null, charging: boolean | null = false) => ({ battery: true, percent, charging });

test("a battery that runs down is said twice, each level once, and forgotten once it charges", () => {
    let said: BatteryLevel | undefined;
    const heard: string[] = [];
    for (const reading of [at(40), at(15.4), at(15), at(12), at(7), at(6), at(3), at(4, true), at(9, true), at(9), at(5)]) {
        const news = batteryNews(reading, said);
        if (news !== undefined) {
            heard.push(`${reading.percent}: ${news}`);
            said = news === `gone` ? undefined : news;
        }
    }
    expect(heard).toEqual([`15: 15`, `7: 7`, `4: gone`, `9: 15`, `5: 7`]);
});

test("a machine that starts nearly empty says the worse of the two", () => {
    expect(batteryNews(at(5), undefined)).toBe(7);
});

test("a battery that says too little says nothing", () => {
    for (const reading of [null, { battery: false, percent: null, charging: null }, at(null), at(5, null)]) {
        expect(batteryNews(reading, undefined)).toBeUndefined();
    }
});
