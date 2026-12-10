"use client";

import { ShotPair } from "../ShotPair";
import { ClipCuts } from "./Clip";
import styles from "./Screens.module.css";
import { useTabs } from "./useTabs";

// One screenshot at a time behind a tab strip. All panels render; the
// component only toggles hidden. Screenshots come from data/screenshots via
// prepare.ts; the tour clip lives in public/media.
type Screen = {
  id: string;
  label: string;
  cap: string;
  scene?: string;
  /** A clip in public/media in place of a screenshot: its two cuts. */
  clip?: { desktop: string; phone: string };
  path?: string;
};

const screens: Screen[] = [
  { id: "tour", label: "Tour", path: "", clip: { desktop: "tour-desktop", phone: "tour-phone" }, cap: "Tour. Overview, the live map, Analytics, Access logs, search, Error logs, Geo logs, Security and Status, recorded from a demo instance with seeded traffic." },
  { id: "map", label: "Map", scene: "live", path: "map", cap: "Live map. Show requests as markers, clusters or a heatmap on a flat map or globe, over a street map or satellite imagery. Switch to the Banned IPs view to see where CrowdSec bans come from. Live routes end at the server location you configure." },
  { id: "overview", label: "Overview", scene: "dashboard", cap: "Overview. Requests, visitors, bandwidth and errors for the chosen time period, compared with the previous period." },
  { id: "analytics", label: "Analytics", scene: "analytics", cap: "Analytics. Request volume, response codes, latency percentiles, bandwidth, top URLs by host, user agents and ASNs." },
  { id: "access-logs", label: "Access logs", scene: "access-logs", cap: "Access logs. Search every request and filter by status, method, IP, host, country or server." },
  { id: "error-logs", label: "Error logs", scene: "error-logs", cap: "Error logs. Proxy errors from nginx, Caddy and Traefik grouped into problems by message shape and level, with raw entries on the Lines tab. Problems first seen in the last 24 hours show as new, and HTTP errors from nginx or Caddy link to their request in Access Logs." },
  { id: "geo-logs", label: "Geo logs", scene: "geo-logs", cap: "Geo logs. Traffic grouped by place: which locations send requests and how that changes over time." },
  { id: "ip-inspector", label: "IP inspector", scene: "ip-inspector", cap: "IP inspector. Select an address to see its network, request counts, bandwidth, response codes over time, hosts, paths, user agents and recent requests. Its CrowdSec decision, any Spamhaus DROP listing and its AbuseIPDB score sit at the top, and you can ban it or report it from there." },
  { id: "palette", label: "Search", path: "overview", scene: "palette", cap: "Search and commands. Press Ctrl+K on any page, or the search button on a phone. Type the first digits of an IP to find the addresses seen in all kept traffic, or a country, city, host or network name to filter a page by it. It also opens any page and runs actions such as a ban or the live tail." },
  { id: "security", label: "Security", scene: "security", cap: "Security. One tab each for CrowdSec decisions and alerts, the Spamhaus DROP networks in your traffic, and the reports you sent to AbuseIPDB. Decisions show each address's country and scenario, and with machine credentials the DROP tab bans a whole network." },
  { id: "debug-logs", label: "Debug logs", scene: "debug-logs", cap: "Debug logs. Source lines that failed to parse, each with its parse error. Turn on debug capture and it keeps the lines that parsed too, linked to their requests." },
  { id: "status", label: "Status", path: "settings/status", scene: "status", cap: "Status. Ingestion, database, GeoIP and CrowdSec health on one page, with every log source listed and how much each has read. Advisories flag what needs attention, such as a missing ASN database." },
];

export function Screens() {
  const { tabProps, panelProps } = useTabs(screens.length);
  return (
    <section className={styles.screens} id="screens">
      <div className="wrap">
        <h2 className="section-title">The logs must flow.</h2>
        <div className="tabs" role="tablist" aria-label="GeoMetrikks interface">
          {screens.map((screen, index) => (
            <button
              key={screen.id}
              id={`tab-screen-${screen.id}`}
              aria-controls={`panel-screen-${screen.id}`}
              {...tabProps(index)}
            >
              {screen.label}
            </button>
          ))}
        </div>
        {screens.map((screen, index) => {
          const path = screen.path ?? (screen.id === "map" || screen.id === "ip-inspector" ? "map" : screen.id);
          return (
            <div
              key={screen.id}
              className="panel"
              id={`panel-screen-${screen.id}`}
              aria-labelledby={`tab-screen-${screen.id}`}
              {...panelProps(index)}
            >
              <div className={styles.frame}>
                <div className={styles.bar}>
                  <i />
                  <i />
                  <i />
                  <span>geometrikks.home.lan/{path}</span>
                </div>
                {screen.scene ? (
                  <div className={styles.pair}>
                    <ShotPair scene={screen.scene} theme="dark" caption={screen.cap} zoom />
                  </div>
                ) : (
                  screen.clip && <ClipCuts desktop={screen.clip.desktop} phone={screen.clip.phone} />
                )}
              </div>
              <p className={styles.cap}>{screen.cap}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
