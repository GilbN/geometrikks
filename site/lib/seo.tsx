import type { Metadata } from "next";

export const siteOrigin = "https://geometrikks.dev";

export const siteMetadata: Metadata = {
  metadataBase: new URL(siteOrigin),
  icons: { icon: { url: "/favicon.svg", type: "image/svg+xml" } },
};

export function pageMetadata(path: string, title: string, description?: string): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: "GeoMetrikks",
      title,
      description,
      url: path,
      images: [{ url: "/og.png", width: 1280, height: 640, alt: "GeoMetrikks Analytics logo on a world map" }],
    },
    twitter: { card: "summary_large_image" },
  };
}

export function JsonLd({ data }: { data: object }) {
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
