/* Sitemap seeding: the URLs a site already published as its own map, so a crawl starts from the real table of contents instead of discovering it hop by hop. */
import { normalizeUrl } from "./links.js";

const URL_CAP = 2_000;
const CHILD_SITEMAP_CAP = 10;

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
    const roots = robotsSitemaps.length > 0 ? [...robotsSitemaps] : [`${origin}/sitemap.xml`];
    const urls = new Set<string>();
    let capped = false;
    let childBudget = CHILD_SITEMAP_CAP;
    // An index adds its children to the list while it is walked.
    for (const sitemapUrl of roots) {
        if (urls.size >= URL_CAP) {
            capped = true;
            break;
        }
        const xml = await fetchText(sitemapUrl);
        if (xml === undefined) {
            continue;
        }
        const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1] ?? "");
        if (/<sitemapindex/i.test(xml)) {
            for (const loc of locs) {
                if (childBudget > 0) {
                    roots.push(decodeXmlEntities(loc));
                    childBudget -= 1;
                } else {
                    capped = true;
                }
            }
            continue;
        }
        for (const loc of locs) {
            const url = normalizeUrl(decodeXmlEntities(loc));
            if (url === undefined) {
                continue;
            }
            if (urls.size >= URL_CAP) {
                capped = true;
                break;
            }
            urls.add(url);
        }
    }
    return { urls: [...urls], capped };
};

const decodeXmlEntities = (text: string): string =>
    text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
