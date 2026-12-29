"""Locales and type names of the GeoLite2 databases.

Import-time safe: no imports.
"""

ALLOWED_GEOIP_LOCALES: list[str] = ["de","en","es","fr","ja","pt-BR","ru","zh-CN"]
GEOIP_LOCALES_DEFAULT: list[str] = ["en"]

# The names geoip2's Reader.city() and Reader.asn() look for in the database type.
CITY_DATABASE_TYPE = "City"
ASN_DATABASE_TYPE = "GeoLite2-ASN"
