export const guides = [
  {
    slug: "pangolin-access-logs",
    category: "Setup",
    title: "Map Pangolin traffic with Traefik access logs",
    description: "Connect a self-hosted Pangolin server to GeoMetrikks and trace a request from a public hostname to the live map.",
    scene: "live",
  },
  {
    slug: "goaccess-vs-geometrikks",
    category: "Comparison",
    title: "GoAccess vs GeoMetrikks",
    description: "Compare GoAccess reports and GeoMetrikks for a single nginx log, live traffic and investigations across servers.",
    scene: "ip-inspector",
  },
  {
    slug: "analytics-without-tracking-scripts",
    category: "Analytics",
    title: "Self-hosted analytics without tracking scripts",
    description: "Find the cause of a traffic spike using only access logs, and see where request counts can mislead you.",
    scene: "analytics",
  },
] as const;

export type GuideSlug = (typeof guides)[number]["slug"];

export function guidePath(slug: GuideSlug) {
  return `/guides/${slug}/`;
}
