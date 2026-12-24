const EXT = '\\.(?:png|jpe?g|gif|webp|bmp)'
export const IMAGE_NAME = new RegExp(EXT, 'i')

// Loose on purpose: a path may hold spaces, so these overlap, and a candidate that is no file is dropped by stat.
const PATTERNS = [
  `\`([^\`\\n]+${EXT})\``, // `code span`
  `\\]\\(<?([^)>\\n]+${EXT})>?\\)`, // ![alt](path)
  // absolute, spaces allowed; a lookahead, so an earlier path on the line does not swallow a later one
  `(?=((?:(?<![A-Za-z])[A-Za-z]:[\\\\/]|(?<![\\w/\\\\.~]|\\b[A-Za-z]:)~?/(?![/\\s]))[^\\n\`"<>|?*]*?${EXT})(?!\\w|\\.\\w))`,
  `([^\\s\`"'()<>\\[\\]*|]+${EXT})(?!\\w|\\.\\w)`, // bare word
].map(source => new RegExp(source, 'gi'))

/** Every spelling in `text` that may be an image path, in reading order. */
export function imagePaths(text: string, home: string): string[] {
  const found = PATTERNS.flatMap(pattern =>
    [...text.matchAll(pattern)].map(m => ({ at: m.index + Math.max(0, m[0].indexOf(m[1]!)), path: m[1]! })),
  ).sort((a, b) => a.at - b.at)
  const paths = found
    .flatMap(({ path }) => {
      if (/^file:/i.test(path)) path = path.replace(/^file:\/\/(?:\/(?=[A-Za-z]:))?/i, '')
      const spellings = [path]
      if (/%[0-9a-f]{2}/i.test(path)) {
        try { spellings.push(decodeURIComponent(path)) } catch { /* a literal % in a name */ }
      }
      return spellings.map(spelling => spelling.replace(/^~(?=[\\/])/, home))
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

/** Each block character as the pixels it fills, four across and eight down, one bit each. */
const BLOCKS: { text: string; on: boolean[] }[] = (() => {
  const block = (text: string, fills: (x: number, y: number) => boolean) => ({
    text,
    on: Array.from({ length: 32 }, (_, i) => fills(i % 4, i >> 2)),
  })
  return [
    block('▀', (_, y) => y < 4),
    ...[...'▁▂▃▅▆▇'].map((char, i) => block(char, (_, y) => y >= [7, 6, 5, 3, 2, 1][i]!)),
    ...[...'▎▌▊'].map((char, i) => block(char, x => x <= i)),
    block('▘', (x, y) => x < 2 && y < 4),
    block('▝', (x, y) => x > 1 && y < 4),
    block('▖', (x, y) => x < 2 && y > 3),
    block('▗', (x, y) => x > 1 && y > 3),
    block('▚', (x, y) => x < 2 === y < 4),
  ]
})()

export type Run = { text: string; color: `#${string}`; backgroundColor: `#${string}` }

/** A 24 or 32 bit BMP as lines of text, each character the block and two colours nearest to its 4 by 8 pixels. */
export function bmpToLines(bmp: Uint8Array): Run[][] {
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength)
  const start = view.getUint32(10, true)
  const width = view.getInt32(18, true)
  const signed = view.getInt32(22, true) // negative: rows run top down
  const height = Math.abs(signed)
  const bytes = view.getUint16(28, true) / 8
  if (bytes !== 3 && bytes !== 4) throw new Error(`a ${bytes * 8} bit BMP`)
  const stride = Math.ceil((width * bytes) / 4) * 4
  const columns = Math.max(1, Math.round(width / 4))
  const rows = Math.max(1, Math.round(height / 8))
  const lines: Run[][] = Array.from({ length: rows }, () => [])
  const pixels = new Float64Array(32 * 3)
  for (let cell = 0; cell < columns * rows; cell++) {
    const all = [0, 0, 0]
    for (let i = 0; i < 32; i++) {
      const x = Math.min(width - 1, (cell % columns) * 4 + (i % 4))
      const y = Math.min(height - 1, Math.floor(cell / columns) * 8 + (i >> 2))
      const at = start + (signed < 0 ? y : height - 1 - y) * stride + x * bytes
      const alpha = bytes === 4 ? bmp[at + 3]! / 255 : 1 // over black
      for (let c = 0; c < 3; c++) all[c]! += pixels[i * 3 + c] = bmp[at + 2 - c]! * alpha
    }
    // The best split leaves each side nearest its own mean, which is where the sums squared over the counts peak.
    let best = -1
    let run!: Run
    for (const { text, on } of BLOCKS) {
      const sum = [0, 0, 0]
      let count = 0
      for (let i = 0; i < 32; i++) if (on[i]) for (let c = (count++, 0); c < 3; c++) sum[c]! += pixels[i * 3 + c]!
      let score = 0
      for (let c = 0; c < 3; c++) score += sum[c]! ** 2 / count + (all[c]! - sum[c]!) ** 2 / (32 - count)
      if (score <= best + 1e-6) continue
      best = score
      const hex = (total: number[], n: number) =>
        `#${total.map(v => Math.round(v / n).toString(16).padStart(2, '0')).join('')}` as const
      run = { text, color: hex(sum, count), backgroundColor: hex(all.map((v, c) => v - sum[c]!), 32 - count) }
    }
    const line = lines[Math.floor(cell / columns)]!
    const last = line.at(-1)
    if (last?.color === run.color && last.backgroundColor === run.backgroundColor) last.text += run.text
    else line.push(run)
  }
  return lines
}
