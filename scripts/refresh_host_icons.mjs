// Run with Node after bun install --frozen-lockfile in site/. Pass a clean Dashboard Icons checkout.
import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { gzipSync } from "node:zlib"

const fingerprints = resolve("scripts/host-icon-sources.json")
const pairsPath = resolve("resources/lib/host-icon-pairs.json")
const output = resolve("resources/static/host-icons")
const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0)
const removals = new Set()
const renames = new Map()
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const xmp =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:description="GeoMetrikks resized this Dashboard Icons file and encoded it as WebP."/></rdf:RDF></x:xmpmeta>'

function read(path) {
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size <= 16 * 1024 * 1024, path)
  return readFileSync(path)
}

export function aliasesFor(ids, metadata) {
  const aliases = new Map(ids.map((id) => [id, new Set()]))
  const referenced = new Set()
  for (const [name, entry] of Object.entries(metadata)) {
    const variants = [entry.colors, entry.wordmark, entry.variants].flatMap((group) =>
      Object.values(group ?? {}),
    )
    for (const id of [name, ...variants]) {
      referenced.add(id)
      const terms = aliases.get(id)
      if (!terms) continue
      if (id !== name) terms.add(name)
      for (const alias of entry.aliases ?? []) {
        assert(typeof alias === "string" && alias.length <= 256)
        if (alias && alias !== id && !alias.includes("://")) terms.add(alias)
      }
    }
  }
  console.log("Unlisted artwork:", ids.filter((id) => !referenced.has(id)).join(", "))
  console.log(
    "Missing references:",
    [...referenced]
      .filter((id) => !aliases.has(id))
      .map((id) => {
        assert.match(id, /^[a-z0-9][a-z0-9-]{0,99}$/)
        return id
      })
      .join(", "),
  )
  return aliases
}

// Upstream aliases include similar products. Only carry a name across a one-to-one rename.
export function keepNames(aliases, previous, hashes, oldHashes, overrides = renames) {
  const byHash = new Map()
  for (const [id, digest] of Object.entries(hashes)) {
    byHash.set(digest, byHash.has(digest) ? null : id)
  }
  const oldDigests = Object.values(oldHashes)
  for (const [id, terms] of previous) {
    if (removals.has(id)) continue
    const digest = oldHashes[id]
    const match = byHash.get(digest)
    const unique =
      match && !previous.has(match) && oldDigests.indexOf(digest) === oldDigests.lastIndexOf(digest)
    const target = aliases.has(id) ? id : (overrides.get(id) ?? (unique ? match : null))
    if (!target) continue
    const dest = aliases.get(target)
    assert(dest, target)
    if (id !== target) dest.add(id)
    for (const name of terms) dest.add(name)
  }
}

// Dashboard Icons uses "-light" for both light artwork and light backgrounds.
export function artworkInfo(id, bytes, rgba, { width, height }) {
  let sum = 0
  let weight = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3]
    sum += alpha * (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2])
    weight += alpha
  }
  return { id, hash: hash(bytes), aspect: width / height, tone: weight ? sum / weight : 0 }
}

export function themePairs(artwork) {
  const pairs = Object.create(null)
  const claimed = new Set()
  const stems = new Set()
  for (const id of artwork.keys()) {
    const match = /^(.+)-(dark|light)$/.exec(id)
    if (match) stems.add(match[1])
  }
  for (const stem of [...stems].sort(compare)) {
    const light = artwork.get(stem + "-light")
    const dark = artwork.get(stem + "-dark")
    const base = artwork.get(stem)
    if (light && dark && light.hash === dark.hash) continue
    // One suffix can point to a wordmark while the base and the other suffix match.
    for (const [first, second] of [
      [light, dark],
      [light, base],
      [base, dark],
    ]) {
      if (!first || !second) continue
      const ratio = first.aspect / second.aspect
      if (ratio > 4 / 3 || ratio < 3 / 4) continue
      // Below 5% we can't reliably tell which background suits each design.
      if (Math.abs(first.tone - second.tone) < 255 * 0.05) continue
      const regular = base && base.hash !== first.hash && base.hash !== second.hash
      const key = regular || !base ? stem + "-dark" : stem
      const order = first.tone > second.tone ? [second.id, first.id] : [first.id, second.id]
      const members = [key, ...order]
      if (members.some((id) => claimed.has(id))) continue
      for (const id of members) claimed.add(id)
      if (regular) order.push(stem + "-adaptive")
      else if (!base) order.push(stem)
      pairs[key] = order
      break
    }
  }
  return pairs
}

export function serializePairs(artwork) {
  const rows = Object.entries(themePairs(artwork)).map(([id, pair]) =>
    JSON.stringify([id, ...pair]),
  )
  return "[\n" + rows.join(",\n") + "\n]\n"
}

async function refresh(source) {
  const sharp = createRequire(new URL("../site/package.json", import.meta.url))("sharp")
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim()
  const revision = git("rev-parse", "HEAD")
  assert.match(revision, /^[a-f0-9]{40}$/)
  assert.equal(git("status", "--porcelain", "--ignored"), "")
  const license = read(join(source, "LICENSE"))
  assert.equal(
    hash(license),
    "e58a8fa57781d1dc7158b333b68c99461031fd2c25dfbd23eac15a8e984cae56",
    "Review the upstream license",
  )
  assert(!readdirSync(source).some((name) => /^notice\b/i.test(name)), "Review the new NOTICE")
  const metadata = JSON.parse(read(join(source, "metadata.json")))
  const sources = new Map()
  for (const ext of ["png", "webp", "svg"]) {
    const dir = join(source, ext)
    assert(lstatSync(dir).isDirectory())
    for (const file of readdirSync(dir)) {
      if (!file.endsWith("." + ext)) continue
      const id = file.slice(0, -ext.length - 1)
      assert.match(id, /^[a-z0-9][a-z0-9-]{0,99}$/)
      if (!removals.has(id) && !sources.has(id)) sources.set(id, join(dir, file))
    }
  }
  const ids = [...sources.keys()].sort(compare)
  const prior = (name) => (existsSync(join(output, name)) ? read(join(output, name)) : null)
  const previous = new Map(JSON.parse(prior("index.json") ?? "[]"))
  const oldHashes = existsSync(fingerprints) ? JSON.parse(read(fingerprints)) : {}
  assert(ids.length >= Math.max(4500, previous.size * 0.95) && ids.length <= 10000)
  assert(Object.keys(metadata).length >= 3200)
  const aliases = aliasesFor(ids, metadata)
  const files = new Map()
  const hashes = Object.create(null)
  for (const id of ids) {
    const input = read(sources.get(id))
    hashes[id] = hash(input)
    // Some upstream PNG files contain SVG and vice versa. Inspect the bytes.
    const image = sharp(input, { limitInputPixels: 40_000_000 })
    assert(["png", "webp", "svg"].includes((await image.metadata()).format), id)
    const bytes = await image
      .resize(96, 96, { fit: "inside", withoutEnlargement: true })
      .withXmp(xmp)
      .webp({ quality: 85, alphaQuality: 100 })
      .toBuffer()
    files.set(id + ".webp", bytes)
  }
  keepNames(aliases, previous, hashes, oldHashes)
  const index = ids.map((id) => JSON.stringify([id, [...aliases.get(id)].sort(compare)]))
  files.set("index.json", Buffer.from("[\n" + index.join(",\n") + "\n]\n"))
  const sourceJSON = JSON.stringify(hashes, null, 2) + "\n"
  files.set("LICENSE.txt", license)
  const deleted = []
  for (const name of existsSync(output) ? readdirSync(output) : []) {
    if (!name.endsWith(".webp") || files.has(name)) continue
    if (removals.has(name.slice(0, -5))) deleted.push(name)
    else files.set(name, prior(name))
  }
  let compressed = 0
  const changed = []
  const artwork = new Map()
  for (const [name, bytes] of files) {
    if (name.endsWith(".webp")) {
      const icon = sharp(bytes, { limitInputPixels: 96 * 96 })
      const info = await icon.metadata()
      assert(
        info.format === "webp" &&
          info.width <= 96 &&
          info.height <= 96 &&
          info.xmp?.toString() === xmp,
        name,
      )
      const id = name.slice(0, -5)
      artwork.set(id, artworkInfo(id, bytes, await icon.ensureAlpha().raw().toBuffer(), info))
    }
    compressed += gzipSync(bytes).length
    if (!prior(name)?.equals(bytes)) changed.push(name)
  }
  assert(compressed < 20 * 1024 * 1024, "Icon bundle exceeds 20 MiB compressed")
  console.log(
    ids.length,
    "icons;",
    Object.keys(metadata).length,
    "entries;",
    compressed,
    "gzip bytes",
  )
  const pairs = serializePairs(artwork)
  const pairsChanged = !existsSync(pairsPath) || read(pairsPath).toString() !== pairs
  if (!changed.length && !deleted.length && !pairsChanged) return console.log("No changes.")
  const notice =
    "Dashboard Icons by Homarr Labs and contributors\nhttps://github.com/homarr-labs/dashboard-icons/tree/" +
    revision +
    "\n\nGeoMetrikks converted the icons to WebP at up to 96 pixels and built a search index.\nSee LICENSE.txt for the Apache 2.0 license. Product names and trademarks belong to\ntheir owners. The icons identify products and imply no endorsement.\n"
  mkdirSync(output, { recursive: true })
  for (const name of changed) writeFileSync(join(output, name), files.get(name))
  for (const name of deleted) unlinkSync(join(output, name))
  writeFileSync(join(output, "NOTICE.txt"), notice)
  writeFileSync(fingerprints, sourceJSON)
  writeFileSync(pairsPath, pairs)
  writeFileSync("resources/lib/host-icon-revision.json", JSON.stringify(revision) + "\n")
  const retired = [...previous.keys()].filter((id) => !aliases.has(id))
  console.log(
    "Revision:",
    revision,
    "\nChanged:",
    changed.join(", "),
    "\nRetired:",
    retired.join(", "),
    "\nDeleted:",
    deleted.join(", "),
  )
}
if (import.meta.main) await refresh(resolve(process.argv[2]))
