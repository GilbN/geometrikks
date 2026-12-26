import styles from "./guide.module.css";

export function Pangolin() {
  return (
    <div className={styles.setup}>
      <p>
        When someone opens your photos app through Pangolin, Traefik handles the HTTP request on your Pangolin
        server. That's where you collect the access log, even if the app runs at home behind a tunnel.
        Raw TCP and UDP resources don't appear in the HTTP log.
      </p>
      <h2>Before you start</h2>
      <p>
        This guide uses self-hosted Pangolin 1.28.3 in <code>/opt/pangolin</code>. If you installed Pangolin
        elsewhere, substitute your directory throughout. Use Docker Compose 2.24.4 or later. Earlier versions
        reject the <code>!override</code> tag that restricts access to port <code>8000</code>.
      </p>
      <p>
        GeoMetrikks runs its own PostgreSQL database with TimescaleDB. A VPS with 1 GB of RAM may run out
        of memory with both apps running. If memory is tight, run GeoMetrikks on another machine and{" "}
        <a href="/docs/sources/loki/">read the log through Grafana Loki</a>.
      </p>
      <p>
        Get your <a href="/docs/get-started/geolite2/">MaxMind account ID, GeoLite2 license key and CARTO basemap key</a>.
      </p>
      <h2>Configure Traefik's access log</h2>
      <p>
        Open <code>/opt/pangolin/config/traefik/traefik_config.yml</code>. If you installed Pangolin without
        CrowdSec, add the <a href="/docs/sources/traefik/#write-the-log-to-a-file">JSON access log block</a>.
      </p>
      <p>
        If you installed CrowdSec with Pangolin,{" "}
        <a href="/docs/sources/traefik/#pangolin">add the three missing fields</a> to the existing{" "}
        <code>accessLog</code> block. Keep the other fields. The new fields give you the host, upstream
        response time and referring page.
      </p>
      <p>
        Pangolin's CrowdSec setup skips 3xx responses that take less than 100 ms. To include fast redirects,
        remove the <code>filters</code> block under <code>accessLog</code>. CrowdSec will read the extra lines too.
      </p>
      <p>
        If Cloudflare connects directly to Traefik, the log shows Cloudflare's address by default.
        Add Cloudflare's ranges to <code>forwardedHeaders.trustedIPs</code> on the <code>websecure</code> entry point.
        Follow{" "}
        <a href="https://docs.pangolin.net/self-host/community-guides/crowdsec#cloudflare-proxy">
          Pangolin's Cloudflare instructions
        </a>. Without CrowdSec, you only need step 1.
        If you use Cloudflare Tunnel, follow the{" "}
        <a href="/docs/sources/traefik/#geometrikks-behind-traefik">instructions for cloudflared</a> instead.
      </p>
      <p>Restart Traefik from the Pangolin directory.</p>
      <pre className="block">{`cd /opt/pangolin
docker compose restart traefik`}</pre>
      <p>
        Open a public resource. Look for its hostname and the time of your visit in{" "}
        <code>/opt/pangolin/config/traefik/logs/access.log</code>.
      </p>
      <p>
        Without rotation, the log can fill the disk. Check{" "}
        <a href="https://docs.pangolin.net/self-host/advanced/traefik-log-rotation">Pangolin's log rotation settings</a>.
        Without CrowdSec, follow <strong>Manual setup</strong>. GeoMetrikks keeps reading the file after{" "}
        <code>copytruncate</code>.
      </p>
      <h2>Connect GeoMetrikks to the log</h2>
      <p>
        Use a new directory on the Pangolin server. These commands overwrite any existing{" "}
        <code>docker-compose.yml</code> and <code>.env</code> files in <code>/opt/geometrikks</code>.
      </p>
      <pre className="block">{`mkdir -p /opt/geometrikks && cd /opt/geometrikks
curl -LO https://raw.githubusercontent.com/GilbN/geometrikks/main/docker-compose.yml
curl -Lo .env https://raw.githubusercontent.com/GilbN/geometrikks/main/.env.example`}</pre>
      <p>
        In <code>/opt/geometrikks/.env</code>,{" "}
        <a href="/docs/get-started/quickstart/#fill-in-env">set the passwords, keys and server name</a>.
        Return here before you start the containers. Add this line to mount the log directory read-only.
      </p>
      <pre className="block">ACCESS_LOG_DIR=/opt/pangolin/config/traefik/logs</pre>
      <p>
        Leave <code>LOGPARSER_LOG_PATHS</code> at its default, <code>/var/log/access/access.log</code>.
        That's the path inside the GeoMetrikks container.
      </p>
      <h2>Join Pangolin's Docker network</h2>
      <p>
        <strong>Create the override file before you start GeoMetrikks.</strong> The default Compose file
        publishes port <code>8000</code> on every interface. Docker can{" "}
        <a href="https://docs.pangolin.net/self-host/dns-and-networking#docker-port-exposure">bypass your host firewall</a>,
        so visitors could reach GeoMetrikks without signing in to Pangolin.
      </p>
      <p>Find the name of Pangolin's Docker network.</p>
      <pre className="block">docker network ls</pre>
      <p>
        Create <code>/opt/geometrikks/docker-compose.override.yml</code> with the contents below.
        If your network has a different name, replace <code>pangolin_frontend</code> here and in the commands below.
      </p>
      <pre className="block">{`services:
  app:
    ports: !override
      - "127.0.0.1:8000:8000"
    networks:
      default:
      pangolin:
        aliases:
          - geometrikks

networks:
  pangolin:
    name: pangolin_frontend
    external: true`}</pre>
      <p>
        This binds port <code>8000</code> to localhost. Traefik reaches the app as <code>geometrikks</code> on
        the shared network. Start GeoMetrikks from <code>/opt/geometrikks</code>.
      </p>
      <pre className="block">docker compose up -d</pre>
      <h2>Open GeoMetrikks through Pangolin</h2>
      <p>
        In the Pangolin dashboard, create a public HTTPS resource on a{" "}
        <a href="https://docs.pangolin.net/manage/sites/understanding-sites#local-site">Local site</a>.
        Set the target protocol to <code>http</code>, the host to <code>geometrikks</code> and the port
        to <code>8000</code>. Keep Pangolin authentication enabled.
      </p>
      <p>
        Open the resource over HTTPS and sign in to Pangolin. Then sign in to GeoMetrikks as <code>admin</code>{" "}
        with your <code>APP_ADMIN_PASSWORD</code>.
      </p>
      <h2>Secure the session and check your login address</h2>
      <p>
        Once HTTPS works, set <code>APP_SESSION_SECURE=true</code> in <code>/opt/geometrikks/.env</code>.
        The browser will only send the session cookie over HTTPS. You can no longer sign in over plain HTTP.
      </p>
      <p>
        By default, GeoMetrikks records Traefik's IP address for logins and disables <strong>Exclude your IP</strong>.
        To use your own address, first list the subnets on Pangolin's network.
      </p>
      <pre className="block">{`docker network inspect pangolin_frontend --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}'`}</pre>
      <p>
        Set <code>APP_TRUSTED_PROXIES</code> in the same file to the subnets Docker lists.
        Separate two subnets with a comma, as in <code>172.18.0.0/16,fd00:1234::/64</code>.
      </p>
      <p>
        If Cloudflare connects directly to Traefik for GeoMetrikks, append Cloudflare's ranges to that list.
        Without those ranges, logins show the Cloudflare address. For Cloudflare Tunnel, append the address
        that <code>cloudflared</code> connects from. This setting has no effect on Traefik's access log.
      </p>
      <p>Apply the changes from <code>/opt/geometrikks</code>.</p>
      <pre className="block">docker compose up -d</pre>
      <p>
        Sign out of GeoMetrikks and sign back in over HTTPS. Check that the new entry in{" "}
        <code>/opt/geometrikks/logs/login.log</code> shows your IP address.
      </p>
      <h2>Trace one fresh request</h2>
      <p>
        Open <strong>Settings &gt; Status</strong> and check that GeoMetrikks can read the file. GeoMetrikks
        starts at the end of the log and skips private IP addresses. You can{" "}
        <a href="/docs/operate/cli/import-logs/">import older requests</a> separately.
      </p>
      <p>
        Visit a public resource from a phone on mobile data. In <strong>Access Logs</strong>, filter
        by <strong>Host</strong> and match the path, time and status. To see whether Pangolin allowed the
        request, check <a href="https://docs.pangolin.net/manage/analytics/request">Pangolin's HTTPS request logs</a>.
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
      <h2>Show CrowdSec decisions</h2>
      <p>
        If you run CrowdSec with Pangolin, GeoMetrikks can reach its Local API at <code>http://crowdsec:8080</code>{" "}
        on the shared network. Leave port <code>8080</code> unpublished.
      </p>
      <p>
        Follow the <a href="/docs/features/crowdsec/#read-access">read access instructions</a> to create a
        separate bouncer key for GeoMetrikks. Apply the settings from <code>/opt/geometrikks</code>.
        Open <strong>Security &gt; Decisions</strong> to see active decisions alongside your traffic.
      </p>
      <p>
        The key gives GeoMetrikks read access only. To ban or unban IPs,{" "}
        <a href="/docs/features/crowdsec/#ban-and-unban">add machine credentials</a>.
        Pangolin's bouncer enforces the bans.
      </p>
    </div>
  );
}
