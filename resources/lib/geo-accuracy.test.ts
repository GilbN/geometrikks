import { expect, test } from "vite-plus/test"
import { accuracyCircle, radiusLabel } from "./geo-accuracy"

test("a circle at the date line takes the short route and stays closed", () => {
  const circle = accuracyCircle([179.9, 60], 50)!
  const [west, east] = circle.bounds
  expect(east[0]).toBeGreaterThan(180)
  expect(east[0] - west[0]).toBeCloseTo(1.799, 2)
  const [ring] = circle.area.geometry.coordinates
  expect(ring[0]).toEqual(ring.at(-1))
  expect(ring[0][1]).toBeCloseTo(60.44966, 4)
  expect(accuracyCircle([10, 85], 1000)).toBeNull()
})

test("a changed estimate shows a range and an unknown estimate stays hidden", () => {
  const ip = { ipAddress: "192.0.2.10" }
  expect(radiusLabel(ip)).toBeNull()
  expect(radiusLabel({ ...ip, minAccuracyRadiusKm: 5, maxAccuracyRadiusKm: 50 })).toBe("5–50 km")
  expect(radiusLabel({ ...ip, minAccuracyRadiusKm: 50, maxAccuracyRadiusKm: 50 })).toBe("50 km")
})
