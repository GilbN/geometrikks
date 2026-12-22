import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import type { ComponentType } from "react";
import screenshots from "@/.generated/screenshots.json";
import { Mark } from "@/components/brand/Mark";
import { Wordmark } from "@/components/brand/Wordmark";
import { Footer } from "@/components/landing/Footer";
import { Lightbox } from "@/components/landing/Lightbox";
import { ShotPair } from "@/components/ShotPair";
import { type GuideSlug, guidePath, guides } from "@/lib/guides";
import { type Manifest, sceneEntry, shotSrc, variant } from "@/lib/screenshots";
import { JsonLd, pageMetadata, siteOrigin } from "@/lib/seo";
import { GoAccess } from "./GoAccess";
import { LogAnalytics } from "./LogAnalytics";
import { Pangolin } from "./Pangolin";
import styles from "./guide.module.css";

const articles: Record<GuideSlug, ComponentType> = {
  "pangolin-access-logs": Pangolin,
  "goaccess-vs-geometrikks": GoAccess,
  "analytics-without-tracking-scripts": LogAnalytics,
};

export const dynamicParams = false;
export const viewport: Viewport = { themeColor: "#010810" };

export function generateStaticParams() {
  return guides.map(({ slug }) => ({ slug }));
}

type Props = { params: Promise<{ slug: string }> };

async function getGuide({ params }: Props) {
  const { slug } = await params;
  return guides.find((guide) => guide.slug === slug) ?? notFound();
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const guide = await getGuide(props);
  const title = guide.title.includes("GeoMetrikks") ? guide.title : `${guide.title} | GeoMetrikks`;
  const metadata = pageMetadata(guidePath(guide.slug), title, guide.description);
  return { ...metadata, openGraph: { ...metadata.openGraph, type: "article" } };
}

export default async function GuidePage(props: Props) {
  const guide = await getGuide(props);
  const Article = articles[guide.slug];
  const desktop = variant(sceneEntry(screenshots as Manifest, guide.scene), "desktop", "dark");
  if (!desktop) throw new Error(`screenshot scene ${guide.scene} has no desktop-dark variant`);
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Article",
          headline: guide.title,
          description: guide.description,
          url: siteOrigin + guidePath(guide.slug),
          image: siteOrigin + shotSrc(desktop),
        }}
      />
      <div className="wrap">
        <nav className={styles.nav} aria-label="Main">
          <a href="/" aria-label="GeoMetrikks home">
            <Mark size={28} />
            <Wordmark size={18} />
          </a>
          <a href="/#guides">Guides</a>
          <a href="/docs/">Docs</a>
        </nav>
        <main>
          <article>
            <header className={styles.header}>
              <div>
                <span className="mono">{guide.category}</span>
                <h1>{guide.title}</h1>
                <p>{guide.description}</p>
              </div>
              <ShotPair scene={guide.scene} theme="dark" desktopLoading="eager" zoom />
            </header>
            <div className={styles.body}>
              <Article />
            </div>
          </article>
        </main>
      </div>
      <Footer />
      <Lightbox />
    </>
  );
}
