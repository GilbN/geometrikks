import type { MetadataRoute } from "next";
import { guidePath, guides } from "@/lib/guides";
import { siteOrigin } from "@/lib/seo";
import { source } from "@/lib/source";
import { versionOfUrl, withSlash } from "@/lib/versions";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const latestPages = source.getPages().filter((page) => versionOfUrl(page.url) === "latest");
  return [
    { url: `${siteOrigin}/` },
    ...guides.map(({ slug }) => ({ url: `${siteOrigin}${guidePath(slug)}` })),
    ...latestPages.map((page) => ({ url: `${siteOrigin}${withSlash(page.url)}` })),
  ];
}
