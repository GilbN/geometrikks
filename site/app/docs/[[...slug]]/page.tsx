import { createRelativeLink } from "fumadocs-ui/mdx";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/layouts/docs/page";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ApiIntro } from "@/components/docs/ApiIntro";
import { OpenAPIPage } from "@/components/docs/api-page";
import { NextBanner } from "@/components/docs/NextBanner";
import { getMDXComponents } from "@/components/mdx";
import { docsMetadata, operationDescription } from "@/lib/docs-metadata";
import { JsonLd, pageMetadata, siteOrigin } from "@/lib/seo";
import { plan, source } from "@/lib/source";
import { NEXT, versionOfUrl, withSlash } from "@/lib/versions";

type Props = { params: Promise<{ slug?: string[] }> };

export const dynamicParams = false;

function Breadcrumbs({ slugs }: { slugs: string[] }) {
  const isNext = slugs[0] === NEXT;
  const root = isNext ? 1 : 0;
  const trail = [{ name: "GeoMetrikks", item: `${siteOrigin}/` }];
  for (let depth = root; depth <= slugs.length; depth++) {
    // Sidebar folders such as API tags have no page to link to.
    const page = source.getPage(slugs.slice(0, depth));
    if (!page) continue;
    const name = depth === root ? "Docs" : (page.data.title ?? page.url);
    trail.push({ name, item: siteOrigin + withSlash(page.url) });
  }
  return (
    <JsonLd
      data={{
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: trail.map((entry, index) => ({ "@type": "ListItem", position: index + 1, ...entry })),
      }}
    />
  );
}

function latestCounterpart(slugs: string[]): string | null {
  if (plan.latest === null) return null;
  const latest = source.getPage(slugs.slice(1));
  return latest ? withSlash(latest.url) : "/docs/";
}

export default async function Page(props: Props) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const header = (
    <>
      <Breadcrumbs slugs={page.slugs} />
      {versionOfUrl(page.url) === NEXT && <NextBanner latestHref={latestCounterpart(page.slugs)} />}
      <DocsTitle>{page.data.title}</DocsTitle>
    </>
  );

  if (page.type === "openapi") {
    return (
      <DocsPage toc={page.data.toc} full={page.data.full}>
        {header}
        <DocsBody>
          <OpenAPIPage {...page.data.getOpenAPIPageProps()} />
        </DocsBody>
      </DocsPage>
    );
  }

  const MDX = page.data.body;
  const version = versionOfUrl(page.url) === NEXT || plan.latest === null ? NEXT : plan.latest;

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      {header}
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX
          components={getMDXComponents({
            a: createRelativeLink(source, page),
            ApiIntro: () => <ApiIntro version={version} />,
          })}
        />
      </DocsBody>
    </DocsPage>
  );
}

export function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const isNext = versionOfUrl(page.url) === NEXT;
  const slug = (isNext ? page.slugs.slice(1) : page.slugs).join("/");
  const override = docsMetadata.get(slug);
  const title = override?.title ?? page.data.title ?? page.url;
  const operation = page.type === "openapi" ? page.data.getOpenAPIPageProps().operations?.[0] : undefined;
  const description = operation
    ? operationDescription(operation, title, page.data.description)
    : override?.description ?? page.data.description;
  return {
    ...pageMetadata(withSlash(page.url), title, description),
    ...(isNext && { robots: { index: false, follow: true } }),
  };
}
