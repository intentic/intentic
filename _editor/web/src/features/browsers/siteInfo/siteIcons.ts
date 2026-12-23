import { computed, inject, type InjectionKey, provide, type Ref, ref } from "vue";
import { siteOf } from "../bookmarks/bookmarkTree";

// The icons of the sites a browser has been to, for what names a site without a tab of it open: the history's rows and a
// new tab's tiles. Provided by the browser they belong to; without one, nothing has an icon.

type SiteIcons = Readonly<Ref<ReadonlyMap<string, string>>>;

const SITE_ICONS: InjectionKey<SiteIcons> = Symbol.for(`intentic.site-icons`);

export const provideSiteIcons = (icons: SiteIcons): void => provide(SITE_ICONS, icons);

/** The icon of an address's site, where one is known. */
export const useSiteIcon = (): ((url: string) => string | undefined) => {
    const icons = inject<SiteIcons>(SITE_ICONS, () => ref(new Map()), true);
    const known = computed(() => icons.value);
    return (url) => known.value.get(siteOf(url));
};
