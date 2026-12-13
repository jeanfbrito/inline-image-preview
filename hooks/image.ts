const EXT = '\\.(?:png|jpe?g|gif|webp|bmp)'
export const IMAGE_NAME = new RegExp(EXT, 'i')

// Loose on purpose: a path may hold spaces, so these overlap, and a candidate that is no file is dropped by stat.
const PATTERNS = [
  `\`([^\`\\n]+${EXT})\``, // `code span`
  `\\]\\(<?([^)>\\n]+${EXT})>?\\)`, // ![alt](path)
  `((?:(?<![A-Za-z])[A-Za-z]:[\\\\/]|~?/)[^\\n\`"<>|?*]*?${EXT})(?!\\w|\\.\\w)`, // absolute, spaces allowed
  `([^\\s\`"'()<>\\[\\]]+${EXT})(?!\\w|\\.\\w)`, // bare word
].map(source => new RegExp(source, 'gi'))

/** Every spelling in `text` that may be an image path, in reading order. */
export function imagePaths(text: string, home: string): string[] {
  const found = PATTERNS.flatMap(pattern =>
    [...text.matchAll(pattern)].map(m => ({ at: m.index + m[0].indexOf(m[1]!), path: m[1]! })),
  ).sort((a, b) => a.at - b.at)
  const paths = found
    .map(({ path }) => {
      if (/^file:/i.test(path)) path = path.replace(/^file:\/\/(?:\/(?=[A-Za-z]:))?/i, '')
      if (/%[0-9a-f]{2}/i.test(path)) {
        try { path = decodeURIComponent(path) } catch { /* a literal % in a name */ }
      }
      return path.replace(/^~(?=[\\/])/, home)
    })
    // Last, once decoded: on Windows a look at \\host\x.png sends that host the person's login hash.
    .filter(path => !/^(?:[a-z]{2,}:[\\/]{2}|[\\/]{2}|[\\/]\?\?)/i.test(path))
  return [...new Set(paths)]
}

/** Whether a file, its links followed, is an image by name: the viewer may run any other kind. */
export const isImageFile = (path: string) =>
  new RegExp(`${EXT}$`, 'i').test(path) && !/^[A-Za-z]:.*:/.test(path) // run.bat:x.png is a stream of run.bat

/** Width and height from a PNG's first 24 bytes; undefined for any other file. */
export function pngSize(head: Uint8Array): { width: number; height: number } | undefined {
  if (head.length < 24 || head[0] !== 0x89 || head[1] !== 0x50) return undefined
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

const DEFAULT_COLOR = 0x01000000

/** A 24 or 32 bit BMP as Raster cells: one half block per two pixels, top and bottom. */
export function bmpToCells(bmp: Uint8Array): { columns: number; rows: number; cells: string } {
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength)
  const start = view.getUint32(10, true)
  const width = view.getInt32(18, true)
  const signed = view.getInt32(22, true) // negative: rows run top down
  const height = Math.abs(signed)
  const bytes = view.getUint16(28, true) / 8
  if (bytes !== 3 && bytes !== 4) throw new Error(`a ${bytes * 8} bit BMP`)
  const stride = Math.ceil((width * bytes) / 4) * 4
  const pixel = (x: number, y: number) => {
    if (y >= height) return DEFAULT_COLOR
    const at = start + (signed < 0 ? y : height - 1 - y) * stride + x * bytes
    const alpha = bytes === 4 ? bmp[at + 3]! / 255 : 1 // over black
    return (Math.round(bmp[at + 2]! * alpha) << 16) | (Math.round(bmp[at + 1]! * alpha) << 8) | Math.round(bmp[at]! * alpha)
  }
  const rows = Math.ceil(height / 2)
  const words = new Uint32Array(width * rows * 3)
  for (let i = 0; i < width * rows; i++) {
    const x = i % width
    const y = Math.floor(i / width) * 2
    words.set([0x2580, pixel(x, y), pixel(x, y + 1)], i * 3) // ▀
  }
  return { columns: width, rows, cells: new Uint8Array(words.buffer).toBase64() }
}
