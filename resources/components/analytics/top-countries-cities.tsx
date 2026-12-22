import { useState } from "react"
import { CountryLabel } from "@/components/country-flag"
import { useFitLayout } from "@/components/data/narrow-layout"
import { RankedNarrowCell, RankedNarrowHeader } from "@/components/data/ranked-narrow"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { formatNumber } from "@/lib/api"
import { useTopCityStats, useTopCountryStats } from "@/lib/queries"
import { TablePaginationFooter, usePagedRows } from "./table-pagination"

export function TopCountriesCities() {
  const [tab, setTab] = useState("countries")
  const { data: countryData, isLoading: isCountryLoading } = useTopCountryStats({
    limit: 25,
    enabled: tab === "countries",
  })
  const { data: cityData, isLoading: isCityLoading } = useTopCityStats({
    limit: 25,
    enabled: tab === "cities",
  })
  const { pageItems: countryItems, ...countryPagination } = usePagedRows(countryData?.items)
  const { pageItems: cityItems, ...cityPagination } = usePagedRows(cityData?.items)
  const [countryLayoutRef, countryNarrow] = useFitLayout<HTMLDivElement>(
    countryItems.map((row) => row.countryCode).join(),
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>Top Countries / Cities</CardTitle>
      </CardHeader>
      <CardContent>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="countries">Countries</TabsTrigger>
            <TabsTrigger value="cities">Cities</TabsTrigger>
          </TabsList>
          <TabsContent value="countries" ref={countryLayoutRef}>
            {isCountryLoading || !countryData ? (
              <Skeleton className="h-48 w-full" />
            ) : (
              <>
                <Table className={countryNarrow ? "table-fixed" : undefined}>
                  {countryNarrow ? (
                    <RankedNarrowHeader label="Country" valueLabel="Hits" />
                  ) : (
                    <TableHeader>
                      <TableRow>
                        <TableHead>Country</TableHead>
                        <TableHead className="text-right">Hits</TableHead>
                        <TableHead className="text-right">Errors</TableHead>
                        <TableHead className="text-right">Unique IPs</TableHead>
                      </TableRow>
                    </TableHeader>
                  )}
                  <TableBody>
                    {countryItems.map((row) =>
                      countryNarrow ? (
                        <TableRow key={row.countryCode}>
                          <RankedNarrowCell
                            primary={<CountryLabel code={row.countryCode} name={row.countryName} />}
                            value={formatNumber(row.hits)}
                            secondary={
                              <>
                                <span>
                                  {formatNumber(row.errorHits)}{" "}
                                  {row.errorHits === 1 ? "error" : "errors"}
                                </span>
                                <span>
                                  {formatNumber(row.uniqueIps)}{" "}
                                  {row.uniqueIps === 1 ? "unique IP" : "unique IPs"}
                                </span>
                              </>
                            }
                          />
                        </TableRow>
                      ) : (
                        <TableRow key={row.countryCode}>
                          <TableCell>
                            <CountryLabel code={row.countryCode} name={row.countryName} />
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatNumber(row.hits)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatNumber(row.errorHits)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatNumber(row.uniqueIps)}
                          </TableCell>
                        </TableRow>
                      ),
                    )}
                  </TableBody>
                </Table>
                <TablePaginationFooter
                  {...countryPagination}
                  label="Top countries pages"
                  onPageChange={countryPagination.setPage}
                />
              </>
            )}
          </TabsContent>
          <TabsContent value="cities">
            {isCityLoading || !cityData ? (
              <Skeleton className="h-48 w-full" />
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>City</TableHead>
                      <TableHead className="text-right">Hits</TableHead>
                      <TableHead className="text-right">Unique IPs</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {cityItems.map((row, index) => (
                      <TableRow key={`${row.city}-${row.countryCode}-${index}`}>
                        <TableCell>
                          <CountryLabel code={row.countryCode}>{row.city}</CountryLabel>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatNumber(row.hits)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatNumber(row.uniqueIps)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <TablePaginationFooter
                  {...cityPagination}
                  label="Top cities pages"
                  onPageChange={cityPagination.setPage}
                />
              </>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}
