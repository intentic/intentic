import { parseVpngateCsv } from "./vpngate.js";

// VPN Gate's public CSV IS this provider's catalog: no account, no server names to type, a country picked and
// a server chosen for you. That makes the parser the whole auto-fill story, so it is pinned against the real
// format, banner and terminator included.

const HEADER = "*vpn_servers";
const COLUMNS =
    "#HostName,IP,Score,Ping,Speed,CountryLong,CountryShort,NumVpnSessions,Uptime,TotalUsers,TotalTraffic,LogType,Operator,Message,OpenVPN_ConfigData_Base64";
const row = (host: string, ip: string, score: string, country: string, config = "Y29uZmln"): string =>
    `${host},${ip},${score},20,296187962,Long,${country},72,7589151454,13176646,689673718444238,2weeks,Operator,,${config}`;

const csv = (...rows: string[]): string => [HEADER, COLUMNS, ...rows, "*", ""].join("\n");

test("only whole, dialable rows are servers, whatever their score reads as", () => {
    const servers = parseVpngateCsv(
        csv(
            row("good", "219.100.37.23", "2964483", "jp"),
            // A short transfer is the realistic failure against a volunteer-funded endpoint.
            "only,three,fields",
            row("no-config", "1.2.3.4", "5", "KR", ""),
            row("odd", "5.6.7.8", "not-a-number", "KR"),
        ),
    );
    expect(servers.map(({ host, ip, country, score }) => [host, ip, country, score])).toEqual([
        ["good", "219.100.37.23", "JP", 2964483],
        ["odd", "5.6.7.8", "KR", 0],
    ]);
});

test("an empty or garbage body yields no servers rather than throwing", () => {
    expect(parseVpngateCsv("")).toEqual([]);
    expect(parseVpngateCsv("<html>we are down</html>")).toEqual([]);
    expect(parseVpngateCsv([HEADER, COLUMNS, "*", ""].join("\n"))).toEqual([]);
});
