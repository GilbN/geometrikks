export function Pangolin() {
  return (
    <>
      <p>
        Did Pangolin let a request through to your photos app? Start with{" "}
        <a href="https://docs.pangolin.net/manage/analytics/request">Pangolin's HTTPS request logs</a>. They show
        the hostname, client IP and whether Pangolin allowed or denied the request. To watch traffic arrive on a
        live map, connect Traefik's access log to GeoMetrikks.
      </p>
      <p>
        Traefik handles HTTP traffic on the Pangolin server. That's where you need the access log, even when the
        photos app runs at home behind a tunnel. Traffic that bypasses Traefik or uses a raw TCP tunnel won't show
        up in this HTTP log.
      </p>
      <h2>Check what Traefik writes</h2>
      <p>
        In the Pangolin directory, open <code>config/traefik/traefik_config.yml</code> and look for{" "}
        <code>accessLog</code>. If it's missing, follow the{" "}
        <a href="/docs/sources/traefik/#pangolin">Pangolin configuration instructions</a> to write JSON to a file.
        The standard Compose mount puts that file at <code>config/traefik/logs/access.log</code> on the host.
      </p>
      <p>
        If you installed CrowdSec with Pangolin, keep the existing fields and{" "}
        <a href="/docs/sources/traefik/#pangolin">add three more</a>. <code>RequestHost</code> identifies the
        site, <code>OriginDuration</code> records upstream time and the <code>Referer</code> header records
        the referring page. Remove the
        installer's <code>filters</code> block if you want every request. It skips 3xx responses that take less
        than 100 ms, which can hide a redirect to the sign-in page.
      </p>
      <p>
        After editing the file, run <code>docker compose restart traefik</code> in the Pangolin directory. Open a
        public resource and check the last few lines of the log for its hostname and the time of your visit.
      </p>
      <h2>Connect the log to GeoMetrikks</h2>
      <p>
        Follow the <a href="/docs/get-started/quickstart/">Docker Compose quickstart</a> in a separate directory
        on the same server. Set the admin and database passwords and add your GeoLite2 and CARTO credentials. If Pangolin lives in{" "}
        <code>/opt/pangolin</code>, add these lines to the GeoMetrikks <code>.env</code> file.
      </p>
      <pre className="block">{`ACCESS_LOG_DIR=/opt/pangolin/config/traefik/logs
LOGPARSER_LOG_PATHS=/var/log/access/access.log`}</pre>
      <p>
        The first path is the directory on your server. The second is the file inside the read-only mount.
        Run <code>docker compose up -d</code> from the GeoMetrikks directory. If the two services run on different
        machines, you can <a href="/docs/sources/loki/">read the log through Loki</a> instead.
      </p>
      <h2>Trace one fresh request</h2>
      <p>
        Open <strong>Settings &gt; Status</strong> and check that GeoMetrikks can read the file. Visit the resource
        again over mobile data. In <strong>Access Logs</strong>, filter by <strong>Host</strong> and match the path,
        time and status.
      </p>
      <p>
        Open the <a href="/docs/features/map/">map</a>, turn on <strong>Live</strong> and reload the resource.
        If GeoLite2 can locate the public IP, the request appears at its approximate location. Otherwise you can
        still find it in Access Logs.
      </p>
      <p>
        If every visit lands at the same data center, check the IP in the log. A CDN or Gerbil's SNI proxy can
        hide the client address. Check the <a href="/docs/sources/proxy-setup/">trusted proxy settings</a>{" "}
        for a CDN or the <a href="/docs/sources/traefik/#pangolin">PROXY protocol note</a> for Gerbil.
      </p>
    </>
  );
}
