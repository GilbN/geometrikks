type DocsMetadata = { title: string; description?: string };

// Released MDX is frozen. Only use wording that fits both latest and next.
export const docsMetadata = new Map<string, DocsMetadata>([
  [
    "",
    {
      title: "Reverse proxy log analysis and setup",
      description:
        "Connect nginx, Nginx Proxy Manager, Traefik, Caddy or Grafana Loki to GeoMetrikks. Map live requests and investigate traffic by IP, host and status.",
    },
  ],
  [
    "sources/nginx",
    {
      title: "Analyze nginx access logs",
      description:
        "Configure nginx JSON access logs for live traffic analysis. Record hostnames and response times, or import older logs in nginx combined format.",
    },
  ],
  [
    "sources/nginx-proxy-manager",
    {
      title: "Nginx Proxy Manager access log dashboard",
      description:
        "Set up a second JSON log for live Nginx Proxy Manager traffic. Import rotated proxy host logs without counting requests twice.",
    },
  ],
  [
    "sources/traefik",
    {
      title: "Traefik access logs and GeoIP mapping",
      description:
        "Write Traefik access logs to a JSON file, keep the client IP and hostname, and map requests from Traefik or a self-hosted Pangolin server.",
    },
  ],
  [
    "sources/caddy",
    {
      title: "Visualize Caddy access logs on a live map",
      description:
        "Configure the Caddyfile to write JSON access logs, record upstream response times and preserve client IPs behind a reverse proxy.",
    },
  ],
  [
    "sources/zoraxy",
    {
      title: "Zoraxy access log dashboard and live map",
      description:
        "Turn on Zoraxy's JSON access log and map its requests live. Record response times, bytes and user names, and keep the client IP behind Cloudflare.",
    },
  ],
  [
    "sources/loki",
    {
      title: "Read reverse proxy logs from Grafana Loki",
      description:
        "Connect GeoMetrikks to Grafana Loki with LogQL selectors. Read access and error logs, check the raw lines and troubleshoot missing requests.",
    },
  ],
  [
    "sources/multiple-sources",
    {
      title: "Monitor multiple reverse proxy servers",
      description:
        "Collect access logs from several servers with GeoMetrikks agents, shared files or Grafana Loki. Filter traffic by server in one dashboard.",
    },
  ],
  [
    "sources/proxy-setup",
    {
      title: "Log real client IPs behind a CDN or proxy",
      description:
        "Seeing a proxy address on the map? Configure nginx, Nginx Proxy Manager, Traefik or Caddy to log client IPs behind a CDN or Cloudflare Tunnel.",
    },
  ],
  ["sources/error-logs", { title: "Analyze nginx, Caddy and Traefik errors" }],
  [
    "features/map",
    {
      title: "Live traffic map and IP geolocation",
      description:
        "Plot access log requests on a world map with GeoLite2. Switch between markers and a heatmap, follow live routes and inspect the IPs at a location.",
    },
  ],
  [
    "features/crowdsec",
    {
      title: "CrowdSec bans and traffic analysis",
      description:
        "Connect the CrowdSec Local API to GeoMetrikks. Check active decisions against your access logs and set up credentials to ban or unban IPs.",
    },
  ],
  [
    "features/ip-inspector",
    {
      title: "Investigate an IP address in access logs",
      description:
        "Look up an IP address to see the hosts and paths it requested, HTTP status codes, bandwidth, network and recent requests.",
    },
  ],
  ["features/chrome-extension", { title: "Chrome extension for IP lookups and bans" }],
  ["features/abuseipdb", { title: "AbuseIPDB checks, reports and blacklist" }],
  ["features/authentication/oidc", { title: "Set up OpenID Connect single sign-on" }],
  [
    "get-started/quickstart",
    {
      title: "Install with Docker Compose",
      description:
        "Run GeoMetrikks and TimescaleDB with Docker Compose. Set up GeoLite2, connect your reverse proxy logs and check that requests reach the dashboard.",
    },
  ],
  [
    "get-started/geolite2",
    {
      title: "Set up MaxMind GeoLite2 and CARTO keys",
      description:
        "Set up MaxMind credentials for IP geolocation and a CARTO key for map tiles. Learn how GeoMetrikks downloads and updates the GeoLite2 databases.",
    },
  ],
  [
    "operate/faq",
    {
      title: "Troubleshoot log ingestion and empty maps",
      description:
        "Fix missing requests, rejected log formats and file permissions. Check Nginx Proxy Manager paths, Loki queries and GeoLite2 setup.",
    },
  ],
  [
    "operate/cli/import-logs",
    {
      title: "Import archived and rotated access logs",
      description:
        "Import plain or gzip access logs with the import-logs command. Choose the log format, set the server name and avoid counting live requests twice.",
    },
  ],
  ["operate/cli/import-loki", { title: "Import historical logs from Grafana Loki" }],
  ["operate/reverse-proxy", { title: "HTTPS behind nginx or SWAG" }],
  [
    "reference/configuration",
    {
      title: "Environment variables and defaults",
      description:
        "Find GeoMetrikks settings and default values for log files, GeoIP, map tiles, data retention, authentication and CrowdSec.",
    },
  ],
]);

export function operationDescription(
  operation: { method: string; path: string },
  summary: string,
  description?: string,
): string {
  const endpoint = `${operation.method.toUpperCase()} ${operation.path}`;
  const sentence = description?.trim().split(/(?<=[.!?])\s+/, 1)[0].replace(/`([^`]+)`/g, '"$1"');
  const prefix = `${endpoint} · `;
  return prefix + (sentence && prefix.length + sentence.length <= 160 ? sentence : `${summary}.`);
}
