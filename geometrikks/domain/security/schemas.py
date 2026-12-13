"""Request and response shapes for the security domain."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal

import msgspec

from geometrikks.domain.geo.dtos import GeoJSONPointGeometry
from geometrikks.domain.security.alert_days import DAILY_ALERT_LIMIT
from geometrikks.services.crowdsec import DecisionType


@dataclass
class IpEnrichment:
    """GeoMetrikks' own knowledge about one IP, joined onto ban decisions."""

    country_code: str | None
    country_name: str | None
    city: str | None
    request_count_24h: int


class IpLocation(msgspec.Struct, rename="camel"):
    """One IP's observed location and its event total in the filtered window."""

    ip: str
    location_id: int
    latitude: float
    longitude: float
    city: str | None
    country_code: str | None
    event_count: int


StrongestDecisionType = Annotated[
    str,
    msgspec.Meta(
        description=(
            "The strongest decision type on it. `ban` beats `captcha`, and other names a bouncer defines come "
            "after both, in alphabetical order."
        )
    ),
]


class BannedIp(msgspec.Struct, rename="camel"):
    """An IP under an active decision."""

    ip: str
    type: StrongestDecisionType


class BannedMapIp(msgspec.Struct, rename="camel", kw_only=True):
    """An IP under an active decision, at one place on the map."""

    ip: str
    location_id: Annotated[int, msgspec.Meta(description="The location's `id`, as `/api/v1/geo-locations` lists it.")]
    city: str | None
    country_code: str | None
    event_count: Annotated[int, msgspec.Meta(description="The IP's geo events in the window, at every location.")]


class BannedMapProperties(msgspec.Struct, rename="camel", kw_only=True):
    """The IPs at one point."""

    group_id: Annotated[str, msgspec.Meta(description="The point's coordinates as `longitude,latitude`.")]
    ip_count: int
    banned_ips: Annotated[list[BannedMapIp], msgspec.Meta(description="The most events first.")]


class BannedMapFeature(msgspec.Struct, rename="camel", kw_only=True):
    """A GeoJSON feature for the IPs that share one point."""

    type: Literal["Feature"]
    id: Annotated[str, msgspec.Meta(description="The same as `properties.groupId`.")]
    geometry: GeoJSONPointGeometry
    properties: BannedMapProperties


class BannedMapStats(msgspec.Struct, rename="camel"):
    """Totals over the IPs on the map."""

    ips: int
    locations: Annotated[int, msgspec.Meta(description="The number of points, which is the number of features.")]
    events: Annotated[int, msgspec.Meta(description="The geo events of every IP on the map, added up.")]
    countries: int
    cities: int


class BannedMapCollection(msgspec.Struct, rename="camel", kw_only=True):
    """A GeoJSON FeatureCollection of the IPs under an active decision.

    IPs at the same coordinates share one feature, and the features are sorted by longitude, then latitude.
    """

    type: Literal["FeatureCollection"]
    features: list[BannedMapFeature]
    stats: BannedMapStats


@dataclass(frozen=True)
class DropNetworkHits:
    """Traffic one DROP network sent in a window."""

    cidr: str
    sbl_id: str
    hits: int
    ips: int
    last_seen: datetime | None


@dataclass(frozen=True)
class DropNetworkOrigin:
    """Where a DROP network's traffic came from, read off its raw access_logs rows."""

    asn: int | None
    as_org: str | None
    last_seen: datetime


class BannedRangeView(msgspec.Struct, rename="camel"):
    """A range under an active decision.

    GeoMetrikks bans a single-address DROP network with an `Ip` decision, and that network shows as its /32 or /128.
    """

    value: Annotated[str, msgspec.Meta(description="The range as a CIDR, such as `203.0.113.0/24`.")]
    type: StrongestDecisionType
    expires_at: Annotated[
        datetime | None,
        msgspec.Meta(
            description=(
                "When the decision with that type ends, the later one when two have the same type. Null when "
                "the LAPI's time left does not parse."
            )
        ),
    ]


SblId = Annotated[str, msgspec.Meta(description="The Spamhaus SBL record id of the listing, such as `SBL123456`.")]


class DropNetworkTrafficView(msgspec.Struct, rename="camel"):
    """One DROP network with the traffic it sent in the window."""

    cidr: str
    sbl_id: SblId
    asn: Annotated[
        int | None,
        msgspec.Meta(
            description=(
                "The ASN most of the network's requests came from. Null when the raw lines have aged out or "
                "carry no ASN."
            )
        ),
    ]
    as_org: Annotated[str | None, msgspec.Meta(description="The name the logs give most often for that ASN.")]
    hits: Annotated[int, msgspec.Meta(description="Requests from the network in the window.")]
    ips: Annotated[int, msgspec.Meta(description="Distinct client IPs in the network that sent them.")]
    last_seen: Annotated[
        datetime | None,
        msgspec.Meta(
            description=(
                "The newest request from the network. Once its raw lines have aged out, the start of the newest "
                "hour or UTC day with traffic."
            )
        ),
    ]
    decision: Annotated[
        BannedRangeView | None,
        msgspec.Meta(
            description="The active decision on the network. Null when it has none or the LAPI did not answer."
        ),
    ]


class DropNetworksResponse(msgspec.Struct, rename="camel"):
    """One page of DROP networks with traffic, with totals over every network."""

    loaded: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "False until GeoMetrikks downloads a DROP network list, and always with DROP_ENABLED=false. Every "
                "count is 0 and `items` is empty then."
            )
        ),
    ]
    days: Annotated[int, msgspec.Meta(description="The window in days, as requested.")]
    total_networks: Annotated[int, msgspec.Meta(description="DROP networks with traffic in the window.")]
    total_ips: Annotated[int, msgspec.Meta(description="Distinct client IPs in those networks.")]
    total_hits: Annotated[int, msgspec.Meta(description="Requests from those networks.")]
    banned_networks: Annotated[
        int,
        msgspec.Meta(description="Networks with traffic that hold an active decision. 0 when the LAPI did not answer."),
    ]
    decisions_available: Annotated[
        bool,
        msgspec.Meta(description="False when the LAPI did not answer. Every `decision` is null then."),
    ]
    items: Annotated[list[DropNetworkTrafficView], msgspec.Meta(description="The most requests first.")]


MAX_BULK_BAN_NETWORKS = 1000


class BanNetworksRequest(msgspec.Struct, rename="camel"):
    """The DROP networks to ban, by name or as every unbanned network with traffic.

    Set exactly one of `networks` and `allUnbannedDays`, or the request gets a 400.
    """

    duration: Annotated[
        str, msgspec.Meta(description="How long each ban lasts, such as `4h`, `30m`, `7d` or `1d12h`.")
    ]
    networks: (
        Annotated[
            list[str],
            msgspec.Meta(
                max_length=MAX_BULK_BAN_NETWORKS,
                description=(
                    f"The networks to ban, as CIDRs from the DROP list, at most {MAX_BULK_BAN_NETWORKS}. A network "
                    "named twice gets one result."
                ),
            ),
        ]
        | None
    ) = None
    all_unbanned_days: Annotated[
        Literal[7, 30, 90] | None,
        msgspec.Meta(
            description=(
                "Ban every DROP network that sent traffic in this many days and has no active decision of any "
                "type, `7`, `30` or `90`."
            )
        ),
    ] = None


class BanNetworkResult(msgspec.Struct, rename="camel"):
    """What happened to one network."""

    network: Annotated[str, msgspec.Meta(description="The network as a CIDR, or as sent when it does not parse.")]
    ok: Annotated[bool, msgspec.Meta(description="True when the network is banned now.")]
    error: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "Why the network is not banned, such as `Not on the DROP list` or the LAPI's error. It starts "
                "with `not attempted` when the run stopped before this network."
            )
        ),
    ]
    already_banned: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "True when the network already had an active decision of any type, a captcha included, and "
                "GeoMetrikks left it alone."
            )
        ),
    ]


class BanNetworksResponse(msgspec.Struct, rename="camel"):
    """The outcome for each network."""

    results: list[BanNetworkResult]
    left_out: Annotated[
        int,
        msgspec.Meta(
            description=(
                f"With `allUnbannedDays`, the networks without a decision past the first {MAX_BULK_BAN_NETWORKS}, "
                "which this run did not try. 0 otherwise."
            )
        ),
    ]


GoDurationLeft = Annotated[
    str,
    msgspec.Meta(
        description="The time left, as a Go duration such as `3h59m12s`. Negative once the decision has expired."
    ),
]
DecisionTarget = Annotated[
    str,
    msgspec.Meta(
        description=(
            "What the decision targets. An IP for scope `Ip`, a CIDR for `Range`, and a country code or AS number "
            "for other scopes."
        )
    ),
]
DecisionTypeName = Annotated[
    str, msgspec.Meta(description="The remediation, `ban`, `captcha` or a name a bouncer defines.")
]
DecisionOrigin = Annotated[
    str,
    msgspec.Meta(
        description=(
            "Where the decision came from, such as `crowdsec` for a local detection, `cscli` for a ban made on the "
            "command line, `CAPI` or `lists` for a blocklist, and `geometrikks` for a ban made here."
        )
    ),
]
StoredCountryName = Annotated[
    str | None,
    msgspec.Meta(description="From GeoMetrikks' own traffic, else from its GeoIP database. Null for non-IP scopes."),
]
RequestCount24h = Annotated[
    int | None,
    msgspec.Meta(
        description=(
            "Requests from the IP in the access logs over the last 24 hours. Null for scopes other than `Ip`."
        )
    ),
]


class CrowdSecStatusResponse(msgspec.Struct, rename="camel"):
    """Whether the CrowdSec integration is on and what it can do."""

    enabled: Annotated[
        bool,
        msgspec.Meta(
            description="True when CROWDSEC_LAPI_URL and CROWDSEC_BOUNCER_API_KEY are set."
        ),
    ]
    write_enabled: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "True when CROWDSEC_MACHINE_ID and CROWDSEC_MACHINE_PASSWORD are set too. Banning, unbanning and "
                "the alert endpoints need them. This does not test the credentials."
            )
        ),
    ]
    lapi_reachable: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "Whether the LAPI answered the last decision stream poll. Before the first poll, or with no "
                "poller, GeoMetrikks asks the LAPI during this request."
            )
        ),
    ]
    live_updates: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "Whether `/ws/crowdsec` streams decision changes. False when the scheduler is off or the server "
                "runs without its database."
            )
        ),
    ] = False


class DecisionView(msgspec.Struct, rename="camel"):
    """One active CrowdSec decision."""

    id: Annotated[int | None, msgspec.Meta(description="The LAPI's decision id.")]
    ip: DecisionTarget
    type: DecisionTypeName
    scope: Annotated[str, msgspec.Meta(description="What `ip` holds, such as `Ip`, `Range`, `Country` or `AS`.")]
    origin: DecisionOrigin
    scenario: Annotated[
        str,
        msgspec.Meta(
            description=(
                "The scenario that raised the decision. A manual decision holds its reason instead, and one made "
                "in GeoMetrikks reads like `geometrikks/manual-ban: spam`."
            )
        ),
    ]
    duration: GoDurationLeft
    country_code: str | None
    country_name: StoredCountryName
    city: str | None
    request_count_24h: RequestCount24h = msgspec.field(name="requestCount24h")


class GroupedDecisionView(msgspec.Struct, rename="camel"):
    """One of the decisions on a target."""

    id: Annotated[int | None, msgspec.Meta(description="The LAPI's decision id.")]
    type: DecisionTypeName
    origin: DecisionOrigin
    scenario: str
    duration: GoDurationLeft


class DecisionGroupView(msgspec.Struct, rename="camel"):
    """Every active decision on one target, as one row.

    CrowdSec makes one decision per scenario, so an IP that set off three scenarios holds three.
    """

    ip: DecisionTarget
    scope: Annotated[str, msgspec.Meta(description="What `ip` holds, such as `Ip`, `Range`, `Country` or `AS`.")]
    type: Annotated[
        str,
        msgspec.Meta(
            description="The strongest remediation among the decisions. `ban` beats `captcha`, which beats the rest."
        ),
    ]
    duration: Annotated[
        str,
        msgspec.Meta(
            description="The longest time left among the decisions, as a Go duration such as `3h59m12s`."
        ),
    ]
    origins: Annotated[list[str], msgspec.Meta(description="Each origin once, in the order of `decisions`.")]
    decision_count: int
    decisions: Annotated[list[GroupedDecisionView], msgspec.Meta(description="Longest time left first.")]
    country_code: str | None
    country_name: StoredCountryName
    city: str | None
    request_count_24h: RequestCount24h = msgspec.field(name="requestCount24h")


class OriginCount(msgspec.Struct, rename="camel"):
    """The number of active decisions from one origin."""

    origin: str
    count: int


class ScenarioCount(msgspec.Struct, rename="camel"):
    """The number of decisions or alerts from one scenario."""

    scenario: str
    count: int


class DecisionSplit(msgspec.Struct, rename="camel"):
    """The active decisions by what they do. Each decision counts once."""

    bans: Annotated[int, msgspec.Meta(description="Bans on anything but a range.")]
    ranges: Annotated[int, msgspec.Meta(description="Decisions on a range, of any type.")]
    captchas: Annotated[int, msgspec.Meta(description="Captchas on anything but a range.")]
    other: Annotated[int, msgspec.Meta(description="Every other type, such as `throttle`, on anything but a range.")]


class CrowdSecStatsResponse(msgspec.Struct, rename="camel"):
    """Counts of the active CrowdSec decisions across every origin."""

    total: int
    split: DecisionSplit
    expiring_soon: Annotated[int, msgspec.Meta(description="Decisions with `expiringSoonHours` hours or less left.")]
    expiring_soon_hours: int
    by_origin: Annotated[list[OriginCount], msgspec.Meta(description="Every origin, the most decisions first.")]
    top_scenarios: Annotated[
        list[ScenarioCount], msgspec.Meta(description="The ten scenarios with the most decisions, the most first.")
    ]


class AlertView(msgspec.Struct, rename="camel"):
    """One CrowdSec alert, a scenario that fired against a source."""

    id: Annotated[int | None, msgspec.Meta(description="The LAPI's alert id.")]
    scenario: str
    kind: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "Where the alert came from, such as `crowdsec` for a log scenario, `waf` or `bot-detection`. Null "
                "from a LAPI that predates the field."
            )
        ),
    ]
    message: str
    events_count: Annotated[int, msgspec.Meta(description="How many events set off the scenario.")]
    created_at: Annotated[str, msgspec.Meta(description="When the LAPI stored the alert, as RFC 3339.")]
    machine_id: Annotated[
        str | None, msgspec.Meta(description="The CrowdSec machine that sent the alert.")
    ]
    scope: Annotated[str, msgspec.Meta(description="What `value` holds, such as `Ip` or `Range`.")]
    value: Annotated[str, msgspec.Meta(description="The source the alert is about, such as an IP.")]
    country_code: str | None
    country_name: Annotated[
        str | None,
        msgspec.Meta(description="From GeoMetrikks' own traffic or its GeoIP database. The LAPI sends only a code."),
    ]
    as_name: Annotated[str | None, msgspec.Meta(description="The source's network name, as the LAPI gives it.")]
    decision_count: Annotated[
        int, msgspec.Meta(description="The decisions the alert made, expired ones included.")
    ]
    active_decision_count: Annotated[int, msgspec.Meta(description="The decisions still in force.")]
    decision_types: Annotated[
        list[str],
        msgspec.Meta(description="Each decision type once, in the order the LAPI lists the decisions."),
    ]


class AlertPageView(msgspec.Struct, rename="camel"):
    """One page of CrowdSec alerts, newest first."""

    alerts: list[AlertView]
    next_cursor: Annotated[
        str | None,
        msgspec.Meta(description="Pass it as `before` to get the next, older page. Null on the last page."),
    ]


class AlertDayCount(msgspec.Struct, rename="camel"):
    """How many alerts started on one day."""

    date: Annotated[str, msgspec.Meta(description="The day in the requested timezone, as `YYYY-MM-DD`.")]
    count: int


class AlertsPerDayView(msgspec.Struct, rename="camel"):
    """Alerts per day over the last days, oldest day first."""

    days: list[AlertDayCount]
    total: Annotated[int, msgspec.Meta(description="The sum of `days`.")]
    capped: Annotated[
        bool,
        msgspec.Meta(
            description=(
                f"True when the LAPI returned more than {DAILY_ALERT_LIMIT} alerts. The counts then cover the "
                f"{DAILY_ALERT_LIMIT} it stored last, and any day can count short, the oldest days most."
            )
        ),
    ]


class AlertDecisionView(msgspec.Struct, rename="camel"):
    """A decision an alert made, still in force or expired."""

    id: Annotated[int | None, msgspec.Meta(description="The LAPI's decision id.")]
    type: DecisionTypeName
    scope: str
    value: str
    origin: DecisionOrigin
    scenario: str
    duration: GoDurationLeft
    expired: bool
    simulated: Annotated[
        bool, msgspec.Meta(description="True when CrowdSec ran the scenario in simulation mode and enforces nothing.")
    ]


class AlertContextView(msgspec.Struct, rename="camel"):
    """One context key the scenario recorded, with every value it saw."""

    key: str
    values: list[str]


class AlertEventView(msgspec.Struct, rename="camel"):
    """One event the LAPI kept for an alert."""

    timestamp: Annotated[str, msgspec.Meta(description="When the event happened, usually as RFC 3339.")]
    meta: Annotated[
        dict[str, str], msgspec.Meta(description="The event's metadata, such as the log type and the source IP.")
    ]


class AlertDetailView(AlertView, rename="camel"):
    """One CrowdSec alert with its context, stored events and decisions."""

    simulated: Annotated[
        bool, msgspec.Meta(description="True when CrowdSec ran the scenario in simulation mode.")
    ]
    start_at: Annotated[str | None, msgspec.Meta(description="When the first event happened.")]
    stop_at: Annotated[str | None, msgspec.Meta(description="When the last event happened.")]
    as_number: Annotated[str | None, msgspec.Meta(description="The source's AS number, as the LAPI gives it.")]
    range: Annotated[str | None, msgspec.Meta(description="The source's network as a CIDR, as the LAPI gives it.")]
    context: list[AlertContextView]
    events: Annotated[
        list[AlertEventView],
        msgspec.Meta(description="A sample of the events. The LAPI keeps fewer than `eventsCount` on busy alerts."),
    ]
    decisions: list[AlertDecisionView]


class BanRequest(msgspec.Struct, rename="camel"):
    """What to ban, for how long and why."""

    ip: Annotated[
        str,
        msgspec.Meta(
            description=(
                "An IP, or a range in CIDR form such as `203.0.113.0/24`. A /32 or /128 becomes an IP decision."
            )
        ),
    ]
    duration: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "How long the decision lasts, such as `4h`, `30m`, `7d` or `1d12h`. Defaults to "
                "CROWDSEC_DEFAULT_BAN_DURATION, 4h by default."
            )
        ),
    ] = None
    reason: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The reason the decision carries. Defaults to `manual ban from GeoMetrikks`, or "
                "`manual captcha from GeoMetrikks` for a captcha."
            )
        ),
    ] = None
    type: Annotated[DecisionType, msgspec.Meta(description="`ban` or `captcha`. Defaults to `ban`.")] = "ban"


class UnbanRequest(msgspec.Struct, rename="camel"):
    """What to unban."""

    ip: Annotated[str, msgspec.Meta(description="An IP, or a range in CIDR form such as `203.0.113.0/24`.")]


class UnbanResponse(msgspec.Struct, rename="camel"):
    """How many decisions the unban deleted."""

    deleted: int


class MatchedClient(msgspec.Struct, rename="camel", kw_only=True):
    """One of the busiest clients on a local list, with its matching network for DROP."""

    ip: str
    requests: int
    network: str | None


class ListTraffic(msgspec.Struct, rename="camel", kw_only=True):
    """Traffic from all matching clients and the five busiest IPs by request count."""

    ips: int
    requests: int
    networks: int | None
    clients: list[MatchedClient]


class ThreatGroups(msgspec.Struct, rename="camel", kw_only=True):
    """Add IP and request counts across groups. Use drop.networks for distinct networks."""

    drop_only: ListTraffic
    both: ListTraffic
    abuseipdb_only: ListTraffic


class ThreatIntelligenceResponse(msgspec.Struct, rename="camel"):
    """Traffic matching each local list. A null result means that list is unavailable."""

    drop: ListTraffic | None
    abuseipdb: ListTraffic | None
    groups: ThreatGroups | None
