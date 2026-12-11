/**
 * Filter bar for the geo-logs page: IP, country, city, server and ASN, each
 * with an include and an exclude list (lazy-loaded facets). Renders as a
 * FilterBar on desktop and inside a FiltersDrawer on phones. Everything on
 * the page (map, stats, chart, top lists, table) reshapes through
 * GeoLogFiltersContext, whose state lives in the URL search params.
 */
import { CountryFlag } from "@/components/country-flag"
import { useState } from "react"
import { Flag, Hash, MapPin, Network, Server } from "lucide-react"
import { ExcludeMyIpButton } from "@/components/data/exclude-my-ip"
import { FilterBar } from "@/components/data/filter-bar"
import { listField, typedField, type FilterBarField } from "@/components/data/filter-bar-fields"
import { FilterRow } from "@/components/data/filter-rail"
import type { PickedValue } from "@/components/command-palette/filter-value-results"
import { FilterChip, TagInput } from "@/components/data/tag-input"
import {
  FilterExcludedIpRows,
  FilterListRow,
  FilterMutedIpsRow,
  FilterMyIpRow,
  FilterSection,
} from "@/components/ui/filter-rows"
import { FiltersDrawer } from "@/components/ui/filters-drawer"
import { useAsnLabel } from "@/hooks/use-asn-label"
import { useMyIpExclusion } from "@/hooks/use-my-ip-exclusion"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useGeoEventFacets } from "@/lib/queries"
import { mutedDrawerCounts } from "@/lib/muted-ips"
import { ipFilterHint, isValidIpFilter } from "@/lib/ip-filter-values"
import { countryDisplayName } from "@/lib/country-flags"
import { addToPair, setDisjointPair } from "@/lib/filter-pairs"
import {
  type GeoLogFilterState,
  countActiveGeoLogFilters,
  EMPTY_GEO_LOG_FILTERS,
  useGeoLogFilters,
} from "@/lib/geo-log-filters-context"

type IpKey = "ips" | "ipsExclude"
type StringInclude = "countryCodes" | "cities" | "servers"
type NumberInclude = "asns"
type StringPair = {
  [Key in StringInclude]: [include: Key, exclude: `${Key}Exclude`]
}[StringInclude]
type NumberPair = {
  [Key in NumberInclude]: [include: Key, exclude: `${Key}Exclude`]
}[NumberInclude]

/** `trailing` goes at the right end of the desktop bar, such as the Buckets menu and Charts switch. */
export function GeoLogsFilterBar({ trailing }: { trailing?: React.ReactNode }) {
  const phone = usePhoneLayout()
  const { filters, setFilters, muted, toggleMuted } = useGeoLogFilters()
  const [facetsEnabled, setFacetsEnabled] = useState(false)
  const { data: facets } = useGeoEventFacets({
    enabled: facetsEnabled || filters.asns.length > 0 || filters.asnsExclude.length > 0,
  })

  const addIp = (key: IpKey) => (value: string) => {
    if (filters[key].includes(value)) return
    // A tap on Exclude your IP lands after a lookup, so the closure can be stale.
    setFilters((prev) =>
      prev[key].includes(value) ? prev : { ...prev, [key]: [...prev[key], value] },
    )
  }
  const removeIp = (key: IpKey, ip: string) =>
    setFilters((prev) => ({ ...prev, [key]: prev[key].filter((v) => v !== ip) }))
  const myIp = useMyIpExclusion(filters.ipsExclude, addIp("ipsExclude"), (ip) =>
    removeIp("ipsExclude", ip),
  )

  const asnLabel = useAsnLabel(facets?.asns)
  // The browser names a country until the facets arrive, as on a shared link.
  const countryName = (code: string) =>
    facets?.countries.find((c) => c.code === code)?.name ?? countryDisplayName(code)
  const countryLabel = (code: string) => {
    const name = countryName(code)
    return name ? `${name} (${code})` : code
  }
  type AsnKey = "asns" | "asnsExclude"
  const setStrings =
    ([includeKey, excludeKey]: StringPair, mode: "include" | "exclude") =>
    (values: string[]) =>
      setFilters((prev): GeoLogFilterState => {
        const [include, exclude] = setDisjointPair(prev[includeKey], prev[excludeKey], mode, values)
        return { ...prev, [includeKey]: include, [excludeKey]: exclude }
      })
  const setNumbers =
    ([includeKey, excludeKey]: NumberPair, mode: "include" | "exclude") =>
    (values: number[]) =>
      setFilters((prev): GeoLogFilterState => {
        const [include, exclude] = setDisjointPair(prev[includeKey], prev[excludeKey], mode, values)
        return { ...prev, [includeKey]: include, [excludeKey]: exclude }
      })
  const removeAsn = (key: AsnKey, asn: number) =>
    setFilters((prev) => ({ ...prev, [key]: prev[key].filter((v) => v !== asn) }))

  const chips = [
    ...filters.ips.map((v) => ({
      key: "ips" as const,
      label: v,
      exclude: false,
      remove: () => removeIp("ips", v),
    })),
    ...filters.ipsExclude.map((v) => ({
      key: "ipsExclude" as const,
      label: v,
      exclude: true,
      remove: () => removeIp("ipsExclude", v),
    })),
    ...filters.asns.map((v) => ({
      key: "asns" as const,
      label: asnLabel(v),
      exclude: false,
      remove: () => removeAsn("asns", v),
    })),
    ...filters.asnsExclude.map((v) => ({
      key: "asnsExclude" as const,
      label: asnLabel(v),
      exclude: true,
      remove: () => removeAsn("asnsExclude", v),
    })),
  ]
  const chipRow = (keys: (IpKey | AsnKey)[]) => {
    const shown = chips.filter((c) => keys.includes(c.key))
    return (
      shown.length > 0 && (
        <FilterRow>
          {shown.map((c) => (
            <FilterChip
              key={`${c.key}:${c.label}`}
              value={c.label}
              exclude={c.exclude}
              onRemove={c.remove}
            />
          ))}
        </FilterRow>
      )
    )
  }

  const urlCount = countActiveGeoLogFilters(filters)
  const { activeCount, clearCount } = mutedDrawerCounts(urlCount, muted.flag)
  const clear = () => setFilters(() => EMPTY_GEO_LOG_FILTERS)

  if (phone) {
    return (
      <div className="flex items-center gap-2" onClick={() => setFacetsEnabled(true)}>
        <ExcludeMyIpButton exclusion={myIp} />
        <FiltersDrawer activeCount={activeCount} clearCount={clearCount} onClear={clear}>
          <TagInput
            onAdd={addIp("ips")}
            validate={isValidIpFilter}
            hint={ipFilterHint}
            placeholder="203.0.113.7"
            aria-label="IP address"
            className="w-full"
            inputClassName="h-10"
          />
          {chipRow(["ips"])}
          <FilterSection label="Show only">
            <FilterListRow
              label="Country"
              search
              iconFor={(code) => <CountryFlag code={code} />}
              options={facets?.countries.map((c) => c.code) ?? []}
              selected={filters.countryCodes}
              onChange={setStrings(["countryCodes", "countryCodesExclude"], "include")}
              labelFor={countryLabel}
              valueFor={(code) => countryName(code) ?? code}
              loading={!facets}
              emptyText="No geo data"
            />
            <FilterListRow
              label="City"
              search
              options={facets?.cities ?? []}
              selected={filters.cities}
              onChange={setStrings(["cities", "citiesExclude"], "include")}
              loading={!facets}
              emptyText="No geo data"
            />
            <FilterListRow
              label="Server"
              options={facets?.servers ?? []}
              selected={filters.servers}
              onChange={setStrings(["servers", "serversExclude"], "include")}
              loading={!facets}
              emptyText="No servers"
            />
            <FilterListRow<number>
              label="ASN"
              search
              options={facets?.asns.map((a) => a.asn) ?? []}
              selected={filters.asns}
              onChange={setNumbers(["asns", "asnsExclude"], "include")}
              labelFor={asnLabel}
              splitLabel
              loading={!facets}
              emptyText="No ASN data"
            />
          </FilterSection>
          <FilterSection label="Exclude">
            <FilterMyIpRow exclusion={myIp} />
            <FilterMutedIpsRow scope={muted} onToggle={toggleMuted} />
            <FilterExcludedIpRows
              values={filters.ipsExclude}
              onAdd={addIp("ipsExclude")}
              onRemove={(ip) => removeIp("ipsExclude", ip)}
              validate={isValidIpFilter}
              hint={ipFilterHint}
            />
            <FilterListRow
              label="Country"
              exclude
              search
              iconFor={(code) => <CountryFlag code={code} />}
              options={facets?.countries.map((c) => c.code) ?? []}
              selected={filters.countryCodesExclude}
              onChange={setStrings(["countryCodes", "countryCodesExclude"], "exclude")}
              labelFor={countryLabel}
              valueFor={(code) => countryName(code) ?? code}
              loading={!facets}
              emptyText="No geo data"
            />
            <FilterListRow
              label="City"
              exclude
              search
              options={facets?.cities ?? []}
              selected={filters.citiesExclude}
              onChange={setStrings(["cities", "citiesExclude"], "exclude")}
              loading={!facets}
              emptyText="No geo data"
            />
            <FilterListRow
              label="Server"
              exclude
              options={facets?.servers ?? []}
              selected={filters.serversExclude}
              onChange={setStrings(["servers", "serversExclude"], "exclude")}
              loading={!facets}
              emptyText="No servers"
            />
            <FilterListRow<number>
              label="ASN"
              exclude
              search
              options={facets?.asns.map((a) => a.asn) ?? []}
              selected={filters.asnsExclude}
              onChange={setNumbers(["asns", "asnsExclude"], "exclude")}
              labelFor={asnLabel}
              splitLabel
              loading={!facets}
              emptyText="No ASN data"
            />
          </FilterSection>
        </FiltersDrawer>
      </div>
    )
  }

  const loadFacets = () => setFacetsEnabled(true)
  const fields: FilterBarField[] = [
    typedField({
      id: "ip",
      label: "IP address",
      chipLabel: "IP",
      icon: Hash,
      include: filters.ips,
      exclude: filters.ipsExclude,
      onChange: (ips, ipsExclude) => setFilters((prev) => ({ ...prev, ips, ipsExclude })),
      labelFor: String,
      mono: true,
      validate: isValidIpFilter,
      hint: ipFilterHint,
      placeholder: "203.0.113.7",
      help: "Takes an address or a CIDR range.",
    }),
    listField({
      id: "country",
      label: "Country",
      icon: Flag,
      include: filters.countryCodes,
      exclude: filters.countryCodesExclude,
      onChange: (countryCodes, countryCodesExclude) =>
        setFilters((prev) => ({ ...prev, countryCodes, countryCodesExclude })),
      labelFor: countryLabel,
      chipValue: (code) => (
        <>
          <CountryFlag code={code} />
          {countryName(code) ?? code}
        </>
      ),
      iconFor: (code) => <CountryFlag code={code} />,
      options: facets?.countries.map((c) => c.code) ?? [],
      loading: !facets,
      emptyText: "No geo data",
      onOpen: loadFacets,
    }),
    listField({
      id: "city",
      label: "City",
      icon: MapPin,
      include: filters.cities,
      exclude: filters.citiesExclude,
      onChange: (cities, citiesExclude) =>
        setFilters((prev) => ({ ...prev, cities, citiesExclude })),
      labelFor: String,
      options: facets?.cities ?? [],
      loading: !facets,
      emptyText: "No geo data",
      onOpen: loadFacets,
    }),
    listField({
      id: "server",
      label: "Server",
      icon: Server,
      include: filters.servers,
      exclude: filters.serversExclude,
      onChange: (servers, serversExclude) =>
        setFilters((prev) => ({ ...prev, servers, serversExclude })),
      labelFor: String,
      options: facets?.servers ?? [],
      loading: !facets,
      emptyText: "No servers",
      onOpen: loadFacets,
    }),
    listField({
      id: "asn",
      label: "ASN",
      icon: Network,
      include: filters.asns,
      exclude: filters.asnsExclude,
      onChange: (asns, asnsExclude) => setFilters((prev) => ({ ...prev, asns, asnsExclude })),
      labelFor: asnLabel,
      chipValue: (asn) => `AS${asn}`,
      options: facets?.asns.map((a) => a.asn) ?? [],
      loading: !facets,
      emptyText: "No ASN data",
      onOpen: loadFacets,
    }),
  ]

  // Geo events carry the same countries, cities, servers and networks as access logs, so the
  // name search ranks them by access-log requests.
  const onPick = (picked: PickedValue) =>
    setFilters((prev) => {
      const add = <T,>(list: T[], value: T) => (list.includes(value) ? list : [...list, value])
      switch (picked.kind) {
        case "country": {
          const [countryCodes, countryCodesExclude] = addToPair(
            prev.countryCodes,
            prev.countryCodesExclude,
            "include",
            picked.code,
          )
          return { ...prev, countryCodes, countryCodesExclude }
        }
        case "city": {
          const [cities, citiesExclude] = addToPair(
            prev.cities,
            prev.citiesExclude,
            "include",
            picked.city,
          )
          return { ...prev, cities, citiesExclude }
        }
        case "server": {
          const [servers, serversExclude] = addToPair(
            prev.servers,
            prev.serversExclude,
            "include",
            picked.server,
          )
          return { ...prev, servers, serversExclude }
        }
        case "asn":
          return {
            ...prev,
            asns: add(prev.asns, picked.asn),
            asnsExclude: prev.asnsExclude.filter((asn) => asn !== picked.asn),
          }
        case "host":
          return prev
      }
    })

  return (
    <FilterBar
      label="Location filters"
      pageId="geo-logs"
      trailing={trailing}
      valueSearch={{ onPick, kinds: ["country", "city", "server", "asn"] }}
      fields={fields}
      activeCount={urlCount}
      onClear={clear}
      myIp={myIp}
      muted={muted}
      onToggleMuted={toggleMuted}
    />
  )
}
