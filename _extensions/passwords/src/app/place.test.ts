import { parsePlace } from "./place.js";

// What a person types into "Works on", read as the place it is.
describe(`parsePlace`, () => {
    it.each<[string, ReturnType<typeof parsePlace>]>([
        [`github.com`, { kind: `site`, host: `github.com` }],
        [` https://www.gitlab.example.com/users/sign_in `, { kind: `site`, host: `gitlab.example.com` }],
        [`FortiClient`, { kind: `program`, program: `FortiClient` }],
        [`C:\\Program Files\\Fortinet\\FortiClient.exe`, { kind: `program`, program: `C:\\Program Files\\Fortinet\\FortiClient.exe` }],
        [`ssh radar@build-01`, { kind: `ssh`, target: `radar@build-01` }],
        [`git github.com`, { kind: `git`, url: `https://github.com` }],
        [`sudo`, { kind: `sudo` }],
        [`sudo as root`, { kind: `sudo`, user: `root` }],
        [``, undefined],
        [`two words.com here`, undefined],
    ])(`reads %j`, (typed, place) => {
        expect(parsePlace(typed)).toEqual(place);
    });
});
