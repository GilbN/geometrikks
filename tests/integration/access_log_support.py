"""Access logs for analytics queries."""

from sqlalchemy import text

_INSERT_LOG_SQL = text(
    "INSERT INTO access_logs (timestamp, ip_address, method, url, "
    "status_code, bytes_sent, request_time, user_agent, country_code, country_name, city, "
    "autonomous_system_number, autonomous_system_organization, host) "
    "VALUES (:ts, :ip, 'GET', :url, :status, :bytes, :rt, :ua, :country, :country_name, :city, "
    ":asn, :asn_org, :host)"
)


def _log_params(
    *, ts, url="/", user_agent=None, status=200, bytes_sent=100, rt=0.01,
    ip="192.0.2.1", country=None, country_name=None, city=None, asn=None, asn_org=None, host=None
):
    return {
        "ts": ts, "url": url, "status": status, "bytes": bytes_sent, "rt": rt, "ua": user_agent,
        "ip": ip, "country": country, "country_name": country_name, "city": city, "asn": asn,
        "asn_org": asn_org, "host": host,
    }


async def insert_log(session, **kwargs):
    await session.execute(_INSERT_LOG_SQL, _log_params(**kwargs))


async def insert_logs(session, rows):
    await session.execute(_INSERT_LOG_SQL, [_log_params(**row) for row in rows])
