import { isChoice } from "./host-icons"

export async function readUpload(file: File) {
  if (file.size > 2 * 1024 * 1024) throw new Error("Choose an image no larger than 2 MiB.")
  const signature = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()))
  const type = signature.startsWith("\x89PNG\r\n\x1a\n")
    ? "image/png"
    : signature.startsWith("\xff\xd8\xff")
      ? "image/jpeg"
      : signature.startsWith("RIFF") && signature.slice(8) === "WEBP"
        ? "image/webp"
        : ""
  if (!type || (file.type && file.type !== type))
    throw new Error("Choose a PNG, JPEG or WebP image.")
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
    const encoded = canvas.toDataURL("image/webp", 0.9)
    if (!isChoice(encoded)) throw new Error("Could not resize this image. Try another file.")
    return encoded
  } finally {
    URL.revokeObjectURL(url)
  }
}
