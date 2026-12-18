import type { Metadata, Viewport } from "next";
import { Agents } from "@/components/landing/Agents";
import { BuiltWith } from "@/components/landing/BuiltWith";
import { Features } from "@/components/landing/Features";
import { Footer } from "@/components/landing/Footer";
import { Guides } from "@/components/landing/Guides";
import { Hero } from "@/components/landing/Hero";
import { Install } from "@/components/landing/Install";
import { Lightbox } from "@/components/landing/Lightbox";
import { Nav } from "@/components/landing/Nav";
import { Phone } from "@/components/landing/Phone";
import { Screens } from "@/components/landing/Screens";
import { Security } from "@/components/landing/Security";
import { Sources } from "@/components/landing/Sources";
import { JsonLd, pageMetadata, siteOrigin } from "@/lib/seo";

const title = "GeoMetrikks | Self-hosted access log analyzer and live map";
const description =
  "Map nginx, Nginx Proxy Manager, Traefik and Caddy access logs in real time. Explore traffic, investigate IPs and manage CrowdSec bans on your own server.";

export const metadata: Metadata = pageMetadata("/", title, description);

export const viewport: Viewport = { themeColor: "#010810" };

const website = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "GeoMetrikks",
  url: `${siteOrigin}/`,
};

const software = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "GeoMetrikks",
  url: `${siteOrigin}/`,
  description,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Docker",
  license: "https://opensource.org/licenses/MIT",
  sameAs: "https://github.com/GilbN/geometrikks",
};

export default function HomePage() {
  return (
    <>
      <link rel="sitemap" href="/sitemap.xml" />
      <JsonLd data={website} />
      <JsonLd data={software} />
      <Nav />
      <Hero />
      <Screens />
      <Phone />
      <Security />
      <Features />
      <Sources />
      <Agents />
      <Install />
      <Guides />
      <BuiltWith />
      <Footer />
      <Lightbox />
    </>
  );
}
