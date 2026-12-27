import type { CallLink, Wants } from "../../models/calls/callLink";
import { draws } from "./pictures";
import { settleVoice, voiceShare } from "./voices";

const linkTo = () => {
    const asked: Wants[] = [];
    // SAFETY: what is drawn only ever asks a link for its pictures.
    return { asked, link: { want: (wants: Wants) => void asked.push(wants) } as unknown as CallLink };
};

it(`asks for the largest of the places a picture is drawn in, and for none once it is drawn nowhere`, () => {
    const { asked, link } = linkTo();
    draws(link, `ada`, `camera`, 720);
    draws(link, `card`, `camera`, 240);
    draws(link, `ada:screen`, `screen`, 900);
    expect(asked.at(-1)).toEqual({ camera: 720, screen: 900 });
    draws(link, `ada`, `camera`, 0);
    draws(link, `ada:screen`, `screen`, 0);
    expect(asked.at(-1)).toEqual({ camera: 240, screen: 0 });
    draws(link, `card`, `camera`, 0);
    expect(asked.at(-1)).toEqual({ camera: 0, screen: 0 });
});

it(`draws a voice at once, lets it fall slower, and draws a quiet room not at all`, () => {
    expect(voiceShare(0.005)).toBe(0);
    expect(voiceShare(0.02)).toBeGreaterThan(0.2);
    expect(voiceShare(1)).toBe(1);
    expect(settleVoice(0, 0.8)).toBe(0.8);
    expect(settleVoice(0.8, 0)).toBeGreaterThan(0.5);
    let drawn = 1;
    for (let read = 0; read < 25; read += 1) {
        drawn = settleVoice(drawn, 0);
    }
    expect(drawn).toBe(0);
});
