/* Sitemap seeding: the URLs a site already published as its own map, so a crawl starts from the real table of contents instead of discovering it hop by hop. */
import { normalizeUrl } from "./links.js";

const URL_CAP = 2_000;
const CHILD_SITEMAP_CAP = 10;
const SITEMAP_CONCURRENCY = 4;

export interface SitemapSeed {
    readonly urls: string[];
    /** True when the cap cut discovery short — the crawl capsule reports it instead of implying totality. */
    readonly capped: boolean;
}

export const fetchSitemapUrls = async (
    startUrl: string,
    robotsSitemaps: string[],
    fetchText: (url: string) => Promise<string | undefined>,
): Promise<SitemapSeed> => {
    const origin = new URL(startUrl).origin;
    const queue = robotsSitemaps.length > 0 ? [...robotsSitemaps] : [`${origin}/sitemap.xml`];
    const urls = new Set<string>();
    let capped = false;
    let childBudget = CHILD_SITEMAP_CAP;
    // Fetch sitemaps in small concurrent waves while processing results in queue order.
    const processXml = (xml: string): void => {
        const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1] ?? "");
        if (/<sitemapindex/i.test(xml)) {
            for (const loc of locs) {
                if (childBudget > 0) {
                    queue.push(decodeXmlEntities(loc));
                    childBudget -= 1;
                } else {
                    capped = true;
                }
            }
            return;
        }
        for (const loc of locs) {
            const url = normalizeUrl(decodeXmlEntities(loc));
            if (url === undefined) {
                continue;
            }
            if (urls.size >= URL_CAP) {
                capped = true;
                return;
            }
            urls.add(url);
        }
    };
    let cursor = 0;
    while (cursor < queue.length && urls.size < URL_CAP) {
        const batch = queue.slice(cursor, cursor + SITEMAP_CONCURRENCY);
        cursor += batch.length;
        const responses = await Promise.all(batch.map((sitemapUrl) => fetchText(sitemapUrl)));
        for (const xml of responses) {
            if (urls.size >= URL_CAP) {
                capped = true;
                break;
            }
            if (xml !== undefined) {
                processXml(xml);
            }
        }
    }
    if (cursor < queue.length && urls.size >= URL_CAP) {
        capped = true;
    }
    return { urls: [...urls], capped };
};

const decodeXmlEntities = (text: string): string =>
    text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
