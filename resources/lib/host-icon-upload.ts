import { isUpload } from "./host-icons"

const MAX_BYTES = 2 * 1024 * 1024
const tooLarge = "Choose an image no larger than 2 MiB."
const downloadError = "Could not download the image. Save it to your device and use Upload."

async function downloadImage(link: string, signal: AbortSignal) {
  const url = URL.canParse(link) ? new URL(link) : null
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Enter a direct HTTP or HTTPS image URL without login details.")

  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  }).catch(() => null)
  if (!response?.ok || !response.body) {
    void response?.body?.cancel().catch(() => {})
    throw new Error(downloadError)
  }

  // Content-Length can be absent or describe the compressed response.
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    void response.body.cancel().catch(() => {})
    throw new Error(tooLarge)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read().catch(() => {
      throw new Error(downloadError)
    })
    if (done) return new Blob(chunks)
    size += value.byteLength
    if (size > MAX_BYTES) {
      void reader.cancel().catch(() => {})
      throw new Error(tooLarge)
    }
    chunks.push(value)
  }
}

async function imageType(file: Blob) {
  const signature = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()))
  if (signature.startsWith("\x89PNG\r\n\x1a\n")) return "image/png"
  if (signature.startsWith("\xff\xd8\xff")) return "image/jpeg"
  if (signature.startsWith("RIFF") && signature.slice(8) === "WEBP") return "image/webp"
  // The browser's SVG decoder checks the XML, including files with a prolog or comments.
  return (await file.text()).trimStart().startsWith("<") ? "image/svg+xml" : ""
}

export async function readUpload(source: File | string, signal: AbortSignal) {
  const file = typeof source === "string" ? await downloadImage(source, signal) : source
  if (file.size > MAX_BYTES) throw new Error(tooLarge)
  const type = await imageType(file)
  if (!type || (file.type.startsWith("image/") && file.type !== type))
    throw new Error("Choose a PNG, JPEG, WebP or SVG image.")
  signal.throwIfAborted()
  // Keep SVG in image mode. Only the PNG drawn on the canvas goes to the server.
  const url = URL.createObjectURL(file.slice(0, file.size, type))
  try {
    const img = new Image()
    img.src = url
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error("Could not read this image."))
    })
    const { naturalWidth: width, naturalHeight: height } = img
    const longest = Math.max(width, height)
    if (!width || !height || longest > 4096)
      throw new Error("Choose an image up to 4096 pixels wide and tall.")
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round((96 * width) / longest))
    canvas.height = Math.max(1, Math.round((96 * height) / longest))
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("This browser could not resize the image.")
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const encoded = canvas.toDataURL("image/png")
    if (!isUpload(encoded)) throw new Error("Could not resize this image. Try another file.")
    return encoded
  } finally {
    URL.revokeObjectURL(url)
  }
}
