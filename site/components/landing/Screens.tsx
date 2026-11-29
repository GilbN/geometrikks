"use client";

import screenshots from "@/.generated/screenshots.json";
import { type Manifest, sceneEntry, shotSrc, variant } from "@/lib/screenshots";
import { ShotPair } from "../ShotPair";
import { ClipVideo } from "./Clip";
import styles from "./Screens.module.css";
import { useTabs } from "./useTabs";

// One screenshot at a time behind a tab strip. All panels render; the
// component only toggles hidden. Screenshots come from data/screenshots via
// prepare.ts; the map clip lives in public/media.
type Screen = {
  id: string;
  label: string;
  cap: string;
  scene?: string;
  /** A clip in public/media in place of a screenshot. */
  clip?: string;
  path?: string;
};

const screens: Screen[] = [
  { id: "map", label: "Map", clip: "map-desktop", cap: "Live map. Show requests as markers, clusters or a heatmap on a flat map or globe, over a street map or satellite imagery. Switch to the Banned IPs view to see where CrowdSec bans come from. Live routes end at the server location you configure." },
  { id: "overview", label: "Overview", scene: "dashboard", cap: "Overview. Requests, visitors, bandwidth and errors for the chosen time period, compared with the previous period." },
  { id: "analytics", label: "Analytics", scene: "analytics", cap: "Analytics. Request volume, response codes, latency percentiles, bandwidth, top URLs by host, user agents and ASNs." },
  { id: "access-logs", label: "Access logs", scene: "access-logs", cap: "Access logs. Search every request and filter by status, method, IP, host, country or server." },
  { id: "geo-logs", label: "Geo logs", scene: "geo-logs", cap: "Geo logs. Traffic grouped by place: which locations send requests and how that changes over time." },
  { id: "ip-inspector", label: "IP inspector", scene: "ip-inspector", cap: "IP inspector. Select an address to see its network, request counts, bandwidth, response codes over time, hosts, paths, user agents and recent requests. Its CrowdSec decision, any Spamhaus DROP listing and its AbuseIPDB score sit at the top, and you can ban it or report it from there." },
  { id: "palette", label: "Search", path: "overview", scene: "palette", cap: "Search and commands. Press Ctrl+K on any page, or the search button on a phone. Type the first digits of an IP to find the addresses seen in all kept traffic, or a country, city, host or network name to filter a page by it. It also opens any page and runs actions such as a ban or the live tail." },
  { id: "security", label: "Security", scene: "security", cap: "Security. One tab each for CrowdSec decisions and alerts, the Spamhaus DROP networks in your traffic, and the reports you sent to AbuseIPDB. Decisions show each address's country and scenario, and with machine credentials the DROP tab bans a whole network." },
  { id: "debug-logs", label: "Debug logs", scene: "debug-logs", cap: "Debug logs. Source lines that failed to parse, each with its parse error. Turn on debug capture and it keeps the lines that parsed too, linked to their requests." },
  { id: "status", label: "Status", path: "settings/status", scene: "status", cap: "Status. Ingestion, database, GeoIP and CrowdSec health on one page, with every log source listed and how much each has read. Advisories flag what needs attention, such as a missing ASN database." },
];

// The map tab is a clip, so its phone shot is placed by hand where ShotPair
// would put one.
const livePhone = (() => {
  const shot = variant(sceneEntry(screenshots as Manifest, "live"), "phone", "dark");
  if (!shot) throw new Error("screenshot scene live has no phone-dark variant");
  return shot;
})();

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
                  <div className={styles.clip}>
                    <ClipVideo stem={screen.clip ?? ""} />
                    <img
                      src={shotSrc(livePhone)}
                      width={livePhone.width}
                      height={livePhone.height}
                      alt="The live map on a phone, with routes arriving at the server."
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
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
