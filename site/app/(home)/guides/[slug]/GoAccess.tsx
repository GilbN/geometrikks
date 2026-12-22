export function GoAccess() {
  return (
    <>
      <p>
        If you have yesterday's nginx access log and want to know which URLs used the most bandwidth, start
        with GoAccess. If you keep returning to those logs to follow an IP across several servers, GeoMetrikks
        can collect those requests as they happen.
      </p>
      <h2>Start with one log file</h2>
      <p>
        For a file in nginx's combined format, run this command in a private directory. Choose a different output
        name if you want to keep an existing <code>report.html</code>.
      </p>
      <pre className="block">goaccess access.log --log-format=COMBINED -o report.html</pre>
      <p>
        Open the report locally and check the requested URLs, status codes and bandwidth. The report can include
        client IPs and private paths, so keep it out of your public web directory. Omit <code>-o report.html</code>{" "}
        to explore the same file in a terminal over SSH. For a custom log, use the{" "}
        <a href="https://goaccess.io/man">GoAccess manual</a> to match the fields in your file.
      </p>
      <h2>What changes when you keep collecting logs?</h2>
      <p>
        Both tools can show live traffic. <a href="https://goaccess.io/features">GoAccess</a> can update an HTML
        report over a WebSocket and use a GeoIP database with a compatible build. You can also keep parsed data
        between runs with <code>--persist</code> and <code>--restore</code>. You don't need a database server.
      </p>
      <p>
        GeoMetrikks runs a web app alongside TimescaleDB. It tails your proxy logs, looks up addresses with
        GeoLite2 and stores individual requests. You can search those rows while the app continues to read new
        ones.
      </p>
      <table aria-label="Access log workflows">
        <thead>
          <tr><th scope="col">Task</th><th scope="col">GoAccess</th><th scope="col">GeoMetrikks</th></tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Review a file</th>
            <td>Open it in a terminal.</td>
            <td>
              <a href="/docs/operate/cli/import-logs/">Import an archive</a> into the database.
            </td>
          </tr>
          <tr>
            <th scope="row">See live traffic</th>
            <td>Run a live report.</td>
            <td>Open Live tail or the map.</td>
          </tr>
          <tr>
            <th scope="row">Compare servers</th>
            <td>Run one report per server.</td>
            <td>Filter by Server.</td>
          </tr>
        </tbody>
      </table>
      <h2>Follow one address across hosts</h2>
      <p>
        The combined log from the first example leaves out the hostname. Importing that file can't tell you
        which site served each request. For new traffic, use the{" "}
        <a href="/docs/sources/nginx/">nginx JSON format</a> to record the host and give each server a distinct
        name in GeoMetrikks.
      </p>
      <p>
        Suppose a single IP requested a missing login page hundreds of times. Did it try the same path on your
        other sites? With <a href="/docs/sources/multiple-sources/">agents on each server</a>, open GeoMetrikks
        Access Logs, select the time range and filter by the IP. Leave Host and Server clear at first.
      </p>
      <p>
        Open the <a href="/docs/features/ip-inspector/">IP inspector</a> to compare hosts, paths and response codes.
        Narrow the log to a single server to see the sequence of requests there. If you already use{" "}
        <a href="/docs/features/crowdsec/">CrowdSec</a>, you can check whether it has a decision for that address.
      </p>
      <p>
        For an occasional report, the GoAccess command may be all you need. For ongoing investigations, use the{" "}
        <a href="/docs/get-started/quickstart/">GeoMetrikks quickstart</a> to connect one proxy before adding agents.
      </p>
    </>
  );
}
