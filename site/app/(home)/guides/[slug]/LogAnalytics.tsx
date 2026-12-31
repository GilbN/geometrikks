export function LogAnalytics() {
  return (
    <>
      <p>
        A new article goes live and traffic doubles. Did people start reading it, or did a crawler find your
        archive? Start with your reverse proxy's access log. You can investigate the spike without
        adding JavaScript or analytics cookies to visitors' browsers.
      </p>
      <h2>Start with the requests your proxy sees</h2>
      <p>
        Open the article once and look for its path in your access log. Check the time, hostname and response
        code. If you host several sites, recording the hostname lets you tell which one served a request for{" "}
        <code>/</code>. If every client address belongs to your CDN, check your{" "}
        <a href="/docs/sources/proxy-setup/">real IP settings</a> first.
      </p>
      <p>
        Pick the log format for your proxy, such as <a href="/docs/sources/nginx/">nginx</a>,{" "}
        <a href="/docs/sources/traefik/">Traefik</a> or <a href="/docs/sources/caddy/">Caddy</a>. Follow the{" "}
        <a href="/docs/get-started/quickstart/">quickstart</a> to give GeoMetrikks read-only access to the log
        directory. Visit the article again from a public IP, for example on a phone using mobile data.
        Look for the request in <strong>Access Logs</strong>.
      </p>
      <p>
        Did the spike happen before you installed GeoMetrikks? Live collection starts at the end of the file.
        Use <a href="/docs/operate/cli/import-logs/">import-logs</a> to load a rotated archive that covers the
        spike. Only import requests the app hasn't collected yet or they'll count twice.
      </p>
      <h2>Find what changed during the spike</h2>
      <p>
        In <strong>Analytics</strong>, use the Requests chart to find the busiest hour. Use the custom time range to select
        that hour and check <strong>Top URLs</strong>. Look for the article's path alongside the paths for images,
        feeds and downloads. One page load can fetch dozens of files.
      </p>
      <p>
        In <strong>Access Logs</strong>, filter by Host and search for the article path. Check the request path,
        since search also matches referrers and user agents. If one IP stands out, filter by that address and
        clear the search to see what else it requested. A different archive page every second and a trail of
        404s might point to a crawler following old links.
      </p>
      <h2>How many people read the article?</h2>
      <p>
        Logs can't answer that precisely. A shared office address can represent dozens of readers. One person
        switching between Wi-Fi and mobile data can appear under two IPs. Bots and uptime checks count too.
      </p>
      <p>
        A CDN can serve a cached copy without contacting your proxy. A single-page app can change views without
        making a request. And a successful response tells you nothing about how far someone scrolled.
      </p>
      <h2>Decide what to keep</h2>
      <p>
        Access logs can contain personal data, including IPs, URLs, referrers and user agents. Omit fields you
        don't need at the proxy and restrict access to the logs and dashboard. GeoMetrikks keeps raw rows for
        180 days by default. Review <a href="/docs/reference/configuration/">retention settings</a> and set a
        separate rotation policy for the original files. Aggregated statistics can outlive the raw rows.
      </p>
      <p>
        The dashboard uses JavaScript and a session cookie. The operator's browser fetches map tiles from an external provider.
        With AbuseIPDB configured, opening an IP can send it to that service. Looking up an abuse contact can send
        the address to a registry over RDAP. Review <a href="/docs/#outbound-traffic">outbound traffic</a> before
        enabling lookups.
      </p>
    </>
  );
}
