import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { Gallery } from '../types'
import { bmpToLines, IMAGE_NAME, imagePaths, isImageFile, pngSize } from './image'
import type { Run } from './image'

const MAX_IMAGES = 4 // shortcut: the first four files of one message, raise it if replies list more
const MAX_COLUMNS = 100
const MAX_ROWS = 30
const MAX_CHARACTERS = 9000 // of blocks in one drawing: each takes two nodes, and a tree holds 20000
const MAX_BYTES = 64 * 1024 * 1024
const MAX_PIXELS = 100_000_000 // a small file can unpack to gigabytes
const TOO_LARGE = 'more than 100 megapixels'
const PANE = 'gallery'

const gallery = atom({ plugin: 'inline-image-preview', key: 'gallery' } as const, { paths: [], index: 0 } as Gallery, {
  shape: 'gallery-1',
})

type Size = { width: number; height: number }
type Pixels = Size & { path: string; file: string; generation: number }
type Picture =
  | Pixels
  | { path: string; lines: Run[][] }
  | { path: string; error: string }

// Paths travel in the environment, so no name is ever read as PowerShell.
const POWERSHELL = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$in = [Drawing.Image]::FromFile($env:IMG_IN)
$turn = $in.PropertyItems | Where-Object { $_.Id -eq 0x0112 } # EXIF rotation, 1 to 8, as a RotateFlipType
if ($turn) { $in.RotateFlip([int]@(0, 0, 4, 2, 6, 5, 1, 7, 3)[$turn.Value[0]]) }
$scale = [Math]::Min(1.0, [int]$env:IMG_MAX / [Math]::Max($in.Width, $in.Height))
$w = [Math]::Max(1, [int]($in.Width * $scale)); $h = [Math]::Max(1, [int]($in.Height * $scale))
$out = New-Object Drawing.Bitmap $w, $h, ([Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [Drawing.Graphics]::FromImage($out)
$g.InterpolationMode = 'HighQualityBicubic'
$g.PixelOffsetMode = 'HighQuality' # else the edges blend with black
$g.DrawImage($in, 0, 0, $w, $h)
$format = if ($env:IMG_OUT.EndsWith('.png')) { 'Png' } else { 'Bmp' }
$out.Save($env:IMG_OUT, [Drawing.Imaging.ImageFormat]::$format)`

/** Whether `Image` draws pixels here from a file name; its other terminals get blocks. */
async function hasPixels($: EngineInterface) {
  if ((await $.env.get('CLAUDE_CODE_FORCE_TERMINAL_IMAGES')) === '1') return true
  // Across ssh the terminal cannot open this machine's files; in tmux it needs bytes.
  if ((await $.env.get('SSH_CONNECTION')) || (await $.env.get('TMUX'))) return false
  return /ghostty|kitty/i.test(`${await $.env.get('TERM')} ${await $.env.get('TERM_PROGRAM')}`)
}

/** By full path, so a project folder cannot supply its own. */
const powershell = async ($: EngineInterface) =>
  `${(await $.env.get('SystemRoot')) || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`

// Without a colour profile to match, sips writes a picture that has a palette as a BMP with no header.
const SRGB = ['-m', '/System/Library/ColorSync/Profiles/sRGB Profile.icc']

/** Converts with what the system ships: sips on macOS, System.Drawing on Windows. */
async function convert($: EngineInterface, from: string, to: string, format: 'png' | 'bmp', size?: Size) {
  const isWindows = /^[A-Za-z]:/.test(from)
  const { exitCode, stderr } = isWindows
    ? await $.process.run([await powershell($), '-NoProfile', '-NonInteractive', '-Command', POWERSHELL], {
        env: { IMG_IN: from, IMG_OUT: to, IMG_MAX: String(size ? Math.max(size.width, size.height) : 1e6) },
      })
    : await $.process.run([
        ...['/usr/bin/sips', '-s', 'format', format],
        ...(format === 'bmp' ? SRGB : []),
        ...(size ? ['-z', String(size.height), String(size.width)] : []),
        ...[from, '--out', to],
      ])
  if (exitCode !== 0) throw new Error(stderr.trim().split('\n')[0] || `exit code ${exitCode}`)
}

const readBytes = async ($: EngineInterface, path: string, length?: number) =>
  Uint8Array.from(atob((await $.fs.read(path, { as: 'bytes', length })).base64), char => char.charCodeAt(0))

/** The scale at which a picture fills a box. */
const fit = (size: Size, width: number, height: number) =>
  Math.min(width / size.width, height / size.height)

async function load($: EngineInterface, path: string, mtimeMs: number, columns: number, rows: number, characters: number): Promise<Picture> {
  const temp = (await $.env.get('TMPDIR')) || (await $.env.get('TEMP')) || '/tmp'
  const target = `${temp.replace(/[\\/]$/, '')}/claude-inline-image-${crypto.randomUUID()}`
  const made: string[] = []
  const converted = async (from: string, format: 'png' | 'bmp', size?: Size) => {
    const to = `${target}-${made.length}.${format}`
    made.push(to)
    await convert($, from, to, format, size)
    return to
  }
  const clean = () => Promise.all(made.map(file => $.fs.remove(file).catch(() => undefined)))
  try {
    let file = path
    if ((await $.fs.stat(path)).size > MAX_BYTES) throw new Error('larger than 64 MB')
    const head = await readBytes($, file, 24)
    let size = pngSize(head)
    if (!size) {
      let upright = path
      if (!/^[A-Za-z]:/.test(path)) {
        // sips applies a photo's rotation only on the way to BMP, which is not compressed: look at the size first.
        const { stdout } = await $.process.run(['/usr/bin/sips', '-g', 'pixelWidth', '-g', 'pixelHeight', path])
        const [width, height] = [...stdout.matchAll(/^ +pixel\w+: (\d+)$/gm)].map(m => Number(m[1]))
        if (width! * height! > MAX_PIXELS) throw new Error(TOO_LARGE)
        // A BMP has no rotation, and sips would take the unused fourth byte of its pixels for alpha.
        const isBmp = head[0] === 0x42 && head[1] === 0x4d
        if (!isBmp) upright = await converted(path, 'bmp')
      }
      file = await converted(upright, 'png') // left in the temp folder: the terminal reads it by name
      if (upright !== path) await $.fs.remove(upright)
      size = pngSize(await readBytes($, file, 24))
    }
    if (!size) throw new Error('not an image')
    if (size.width * size.height > MAX_PIXELS) throw new Error(TOO_LARGE)
    if (await hasPixels($)) return { path, file, ...size, generation: Math.floor(mtimeMs) }

    // A character is about twice as tall as wide, and is drawn from 4 by 8 pixels.
    const scale = Math.min(1, fit(size, columns * 4, rows * 8), Math.sqrt((characters * 32) / (size.width * size.height)))
    const side = (length: number) => Math.max(1, Math.round(length * scale)) // sips refuses a side of 0
    const small = { width: side(size.width), height: side(size.height) }
    const lines = bmpToLines(await readBytes($, await converted(file, 'bmp', small)))
    await clean()
    return { path, lines }
  } catch (e) {
    await clean()
    throw e
  }
}

/** What is wrong with a file is drawn; a load its draw cancelled is thrown, to run again. */
function failed(path: string, e: any): Picture {
  const error = String(e?.message ?? e)
  if (/aborted/.test(error)) throw e
  return { path, error }
}

/** Keeps a load for later draws. A newer draw cancels an older one's work, so a lost load starts again. */
async function once<T>(kept: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  const shared = kept.get(key)
  if (shared) {
    try {
      return await shared
    } catch {}
  }
  const own = make()
  kept.set(key, own)
  own.catch(() => kept.get(key) === own && kept.delete(key))
  return own
}

const nameOf = (path: string) => path.split(/[\\/]/).pop()!

/** Opens a file in the system's own viewer. */
async function openOutside($: EngineInterface, path: string) {
  const { exitCode, stderr } = /^[A-Za-z]:/.test(path)
    ? await $.process.run(
        [await powershell($), '-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:IMG_IN'],
        { env: { IMG_IN: path } },
      )
    : await $.process.run(['/usr/bin/open', path])
  if (exitCode !== 0) await $.ui.toast(`Cannot open ${nameOf(path)}: ${stderr.trim().split('\n')[0]}`)
}

/** Shows one picture of a list in the gallery; past either end it wraps. */
async function show($: EngineInterface, paths: string[], at: number) {
  const index = (at + paths.length) % paths.length
  await update($, gallery, () => ({ paths, index }))
  const title = `${nameOf(paths[index]!)} (${index + 1} of ${paths.length})`
  await $.ui.open({ id: PANE, title, placement: 'full', focus: true, closeOnEscape: true, rows: 200 })
}

async function cellPixels($: EngineInterface) {
  const { value } = await $.state.get({ plugin: 'engine', key: 'cellPixels' })
  return value ?? { width: 8, height: 16 }
}

/** The image files a text names that exist now, each with the time of its last change. */
async function imageFiles($: EngineInterface, text: string) {
  const files = new Map<string, number>()
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || '~'
  for (const path of imagePaths(text, home)) {
    if (files.size === MAX_IMAGES) break
    const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
    if (stat?.kind === 'file' && stat.realPath && isImageFile(stat.realPath)) files.set(stat.realPath, stat.mtimeMs)
  }
  return [...files]
}

/** One file as a picture, loaded once. A file the terminal reads serves every size; blocks are made for one. */
async function picture($: EngineInterface, loaded: Map<string, Promise<Picture>>, [path, mtimeMs]: [string, number], columns: number, rows: number, characters: number) {
  const size = (await hasPixels($)) ? '' : `${columns}x${rows} ${characters}`
  return once(loaded, `${size} ${mtimeMs} ${path}`, () =>
    load($, path, mtimeMs, columns, rows, characters).catch(e => failed(path, e)),
  )
}

/** Coloured text and not a Raster, whose 1024 colour pairs are too few for a photo. */
const blocks = (Text: any, lines: Run[][]) =>
  lines.map(line => <Text>{line.map(({ text, ...colors }) => <Text {...colors}>{text}</Text>)}</Text>)

/** A picture's box of cells, within a room; `max` 1 keeps a small one at its own size. */
function imageProps(p: Pixels, cell: Size, columns: number, rows: number, max = Infinity) {
  const scale = Math.min(max, fit(p, columns * cell.width, rows * cell.height))
  return {
    source: { file: p.file, format: 'png' as const, generation: p.generation },
    columns: Math.max(1, Math.round((p.width * scale) / cell.width)),
    rows: Math.max(1, Math.round((p.height * scale) / cell.height)),
    alt: p.path,
  }
}

export const register: Register = on => {
  // A message draws again on each scroll; a picture is loaded once, until its file changes.
  const loaded = new Map<string, Promise<Picture>>()
  const seen = new Set<string>() // what the gallery walks, in the order first drawn

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const message = await next(e)
    if (e.surface !== 'terminal' || !IMAGE_NAME.test(e.props.text)) return message

    const columns = Math.max(16, Math.min(MAX_COLUMNS, (e.viewport?.columns ?? 80) - 4))
    const files = await imageFiles($, e.props.text).catch(() => [])
    if (files.length === 0) return message
    const share = MAX_CHARACTERS / files.length
    const found = await Promise.all(files.map(file => picture($, loaded, file, columns, MAX_ROWS, share))).catch(() => [])
    if (found.length === 0) return message

    for (const p of found) if (!('error' in p)) seen.add(p.path)
    const { Box, Text, Link, Image, Button } = $.ui.resolve(e)
    const cell = await cellPixels($)
    const open = (path: string) => () => show($, [...seen], [...seen].indexOf(path))
    const draw = (p: Picture, i: number) => {
      if ('error' in p) return <Text dimColor>Not drawn: {p.error}</Text>
      if ('lines' in p)
        return (
          <Box flexDirection="column">
            {blocks(Text, p.lines)}
            <Box gap={1}>
              <Button key={`open-${i}`} label="open bigger" onPress={open(p.path)} />
              <Button key={`view-${i}`} label="open in viewer" onPress={() => openOutside($, p.path)} />
            </Box>
          </Box>
        )
      return (
        <Button key={`open-${i}`} label={`open ${nameOf(p.path)} bigger`} plain onPress={open(p.path)}>
          <Image {...imageProps(p, cell, columns, MAX_ROWS, 1)} />
        </Button>
      )
    }
    return (
      <Box flexDirection="column">
        {message}
        {found.map((p, i) => (
          <Box flexDirection="column" marginTop={1} marginLeft={2}>
            {draw(p, i)}
            <Link href={encodeURI(`file://${p.path.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/')}`).replace(/[?#]/g, encodeURIComponent)} label={nameOf(p.path)} />
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { Box, Text, Image, Button } = $.ui.resolve(e)
    const { paths, index } = await read($, gallery)
    const path = paths[index]
    if (!path) return <Text dimColor>No picture.</Text>

    const columns = Math.min(255, Math.max(1, e.props.bodyColumns))
    const rows = Math.min(255, Math.max(1, e.props.scroll.bodyRows - 2))
    const stat = await $.fs.stat(path).catch(() => undefined)
    const p = await picture($, loaded, [path, stat?.mtimeMs ?? 0], columns, rows, MAX_CHARACTERS).catch(
      (e): Picture => ({ path, error: String(e?.message ?? e) }),
    )

    return (
      <Box flexDirection="column" alignItems="center">
        {'error' in p ? (
          <Text dimColor>Not drawn: {p.error}</Text>
        ) : 'lines' in p ? (
          <Box flexDirection="column">{blocks(Text, p.lines)}</Box>
        ) : (
          <Image key="picture" {...imageProps(p, await cellPixels($), columns, rows)} />
        )}
        <Box marginTop={1} gap={2}>
          {paths.length > 1 && <Button key="previous" plain hotkey="p" label="previous" onPress={() => show($, paths, index - 1)} />}
          {paths.length > 1 && <Button key="next" plain hotkey="n" label="next" onPress={() => show($, paths, index + 1)} />}
          <Button key="outside" plain hotkey="o" label="open in viewer" onPress={() => openOutside($, path)} />
          <Button key="close" plain hotkey="q" label="close" role="dismiss" onPress={() => $.ui.close({ id: PANE })} />
        </Box>
      </Box>
    )
  })
}
