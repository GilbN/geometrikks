import { expect, test } from "vite-plus/test"
import { groupIpLocations, placeName, requestLocation } from "./ip-locations"

const amsterdam = {
  locationId: 1,
  countryCode: "NL",
  countryName: "Netherlands",
  city: "Amsterdam",
  latitude: 52.37,
  longitude: 4.89,
  ipAddress: "192.0.2.1",
  eventCount: 60,
  state: null,
  stateCode: null,
  postalCode: null,
  asn: null,
  asOrganization: null,
  servers: [],
  lastSeen: null,
}

test("a mapped twin counts toward the same location before ranking and matching", () => {
  const locations = groupIpLocations({
    items: [
      { ...amsterdam, locationId: 2, city: "Rotterdam", eventCount: 100 },
      amsterdam,
      { ...amsterdam, ipAddress: "::ffff:192.0.2.1" },
    ],
    total: 3,
  })
  expect(locations.items.map((place) => place.eventCount)).toEqual([120, 100])
  expect(requestLocation(amsterdam, locations)?.locationId).toBe(1)
})

test("a request needs an unambiguous match on a complete page", () => {
  expect(
    requestLocation(amsterdam, groupIpLocations({ items: [amsterdam], total: 2 })),
  ).toBeUndefined()
  expect(
    requestLocation(
      amsterdam,
      groupIpLocations({ items: [amsterdam, { ...amsterdam, locationId: 2 }], total: 2 }),
    ),
  ).toBeUndefined()
  expect(
    requestLocation(
      amsterdam,
      groupIpLocations({ items: [{ ...amsterdam, longitude: 181 }], total: 1 }),
    ),
  ).toBeUndefined()
  const country = { ...amsterdam, city: null }
  expect(
    requestLocation(country, groupIpLocations({ items: [amsterdam], total: 1 })),
  ).toBeUndefined()
  expect(placeName(country)).toBe("Netherlands")
})
