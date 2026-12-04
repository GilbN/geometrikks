"""Response views built from LAPI decisions and alerts plus GeoMetrikks' own place and traffic data."""

from __future__ import annotations

from geometrikks.domain.security.grouping import DecisionGroup
from geometrikks.domain.security.schemas import (
    AlertContextView,
    AlertDecisionView,
    AlertDetailView,
    AlertEventView,
    AlertView,
    DecisionGroupView,
    DecisionView,
    GroupedDecisionView,
    IpEnrichment,
)
from geometrikks.lib.validation import canonical_ip
from geometrikks.services.crowdsec import Alert, Decision
from geometrikks.services.geoip.locator import GeoIpLocator


def fill_from_geoip(
    enriched: dict[str, IpEnrichment], ips: list[str], geoip: GeoIpLocator | None
) -> dict[str, IpEnrichment]:
    """Add GeoLite2 places for IPs whose stored traffic has no country.

    Bans from mail or SSH scenarios target IPs that never reached the proxy,
    so access_logs holds no rows for them.
    """
    missing = [ip for ip in ips if (known := enriched.get(ip)) is None or known.country_code is None]
    if geoip is None or not missing:
        return enriched
    merged = dict(enriched)
    for ip, place in geoip.locate(missing).items():
        known = enriched.get(ip)
        merged[ip] = IpEnrichment(
            country_code=place.country_code,
            country_name=place.country_name,
            city=place.city,
            request_count_24h=known.request_count_24h if known else 0,
        )
    return merged


def decision_view(decision: Decision, enrichment: IpEnrichment | None) -> DecisionView:
    is_ip_scope = decision.scope == "Ip"
    return DecisionView(
        id=decision.id,
        ip=decision.value,
        type=decision.type,
        scope=decision.scope,
        origin=decision.origin,
        scenario=decision.scenario,
        duration=decision.duration,
        country_code=enrichment.country_code if enrichment else None,
        country_name=enrichment.country_name if enrichment else None,
        city=enrichment.city if enrichment else None,
        request_count_24h=(
            enrichment.request_count_24h if enrichment else (0 if is_ip_scope else None)
        ),
    )


def decision_group_view(group: DecisionGroup, enrichment: IpEnrichment | None) -> DecisionGroupView:
    is_ip_scope = group.scope == "Ip"
    return DecisionGroupView(
        ip=group.value,
        scope=group.scope,
        type=group.type,
        duration=group.duration,
        origins=group.origins,
        decision_count=len(group.decisions),
        decisions=[
            GroupedDecisionView(
                id=d.id, type=d.type, origin=d.origin, scenario=d.scenario, duration=d.duration
            )
            for d in group.decisions
        ],
        country_code=enrichment.country_code if enrichment else None,
        country_name=enrichment.country_name if enrichment else None,
        city=enrichment.city if enrichment else None,
        request_count_24h=(
            enrichment.request_count_24h if enrichment else (0 if is_ip_scope else None)
        ),
    )


def enrichment_key(alert: Alert) -> str:
    """Enrichment rows are keyed by the canonical address, which the LAPI's
    spelling of an IPv6 source need not match."""
    return canonical_ip(alert.source.value) or alert.source.value


def _alert_country(alert: Alert, enrichment: IpEnrichment | None) -> tuple[str | None, str | None]:
    if alert.source.cn is not None:
        # The LAPI sends only a code. The name comes from our lookup, and only
        # when its code matches.
        same_country = enrichment is not None and enrichment.country_code == alert.source.cn
        return alert.source.cn, enrichment.country_name if same_country else None
    if enrichment is None:
        return None, None
    return enrichment.country_code, enrichment.country_name


def _alert_summary(alert: Alert, enrichment: IpEnrichment | None) -> dict:
    country_code, country_name = _alert_country(alert, enrichment)
    return {
        "id": alert.id,
        "scenario": alert.scenario,
        "kind": alert.kind,
        "message": alert.message,
        "events_count": alert.events_count,
        "created_at": alert.created_at,
        "machine_id": alert.machine_id,
        "scope": alert.source.scope,
        "value": enrichment_key(alert) if alert.source.scope == "Ip" else alert.source.value,
        "country_code": country_code,
        "country_name": country_name,
        "as_name": alert.source.as_name,
        "decision_count": len(alert.decisions),
        "active_decision_count": sum(not d.expired for d in alert.decisions),
        "decision_types": list(dict.fromkeys(d.type for d in alert.decisions)),
    }


def alert_view(alert: Alert, enrichment: IpEnrichment | None) -> AlertView:
    return AlertView(**_alert_summary(alert, enrichment))


def alert_detail_view(alert: Alert, enrichment: IpEnrichment | None) -> AlertDetailView:
    source = alert.source
    return AlertDetailView(
        **_alert_summary(alert, enrichment),
        simulated=bool(alert.simulated),
        start_at=alert.start_at,
        stop_at=alert.stop_at,
        as_number=source.as_number,
        range=source.range,
        context=[AlertContextView(key=c.key, values=c.values) for c in alert.context],
        events=[AlertEventView(timestamp=e.timestamp, meta=e.meta) for e in alert.events],
        decisions=[
            AlertDecisionView(
                id=d.id, type=d.type, scope=d.scope, value=d.value, origin=d.origin,
                scenario=d.scenario, duration=d.duration, expired=d.expired,
                simulated=bool(d.simulated),
            )
            for d in alert.decisions
        ],
    )
