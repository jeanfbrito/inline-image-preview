import { expect, test } from 'claude-code/testing'
import { bmpToCells, imagePaths, pngSize, isImageFile } from './image'

const PATH = '/shots/My Project/a.png'
const PNG = new Uint8Array(24)
PNG.set([0x89, 0x50, 0x4e, 0x47])
new DataView(PNG.buffer).setUint32(16, 1920)
new DataView(PNG.buffer).setUint32(20, 1080)

// 2 x 3, 24 bit, bottom up: red and green over blue and white over black and black.
const BMP = new Uint8Array(54 + 24)
const bmp = new DataView(BMP.buffer)
bmp.setUint32(10, 54, true)
bmp.setInt32(18, 2, true)
bmp.setInt32(22, 3, true)
bmp.setUint16(28, 24, true)
BMP.set([0, 0, 0, 0, 0, 0], 54)
BMP.set([255, 0, 0, 255, 255, 255], 62)
BMP.set([0, 0, 255, 0, 255, 0], 70)

const message = (text: string) =>
  ({
    plugin: 'inline-image-preview',
    surface: 'terminal',
    component: 'AssistantMessage',
    props: { text, isFirstOfReply: true },
  }) as const

test('paths: spaces, Windows, links, home, and no urls', async () => {
  const win = 'C:\\Users\\Me\\My Project\\Shot00125.png'
  expect(imagePaths(`\`${win}\`: the close shot`, '/h')).toContain(win)
  expect(imagePaths(`${win}: the close shot`, '/h')).toContain(win)
  expect(imagePaths('![a](/tmp/a%20b.png)', '/h')).toContain('/tmp/a b.png')
  expect(imagePaths('file:///C:/a/b.png', '/h')).toContain('C:/a/b.png')
  expect(imagePaths('`C:\\\\a\\\\b.png`', '/h')).toContain('C:\\\\a\\\\b.png')
  expect(imagePaths('see ~/x.jpg.', '/h')).toContain('/h/x.jpg')
  expect(imagePaths('see out/x.png, done', '/h')).toContain('out/x.png')
  expect(imagePaths('https://a.com/b.png', '/h').filter(p => /^http|^\/\//.test(p))).toEqual([])
})

test('a PNG header gives its size, another file none', async () => {
  expect(pngSize(PNG)).toEqual({ width: 1920, height: 1080 })
  expect(pngSize(BMP)).toBeUndefined()
})

test('a BMP becomes half blocks, top row first, an odd last row open', async () => {
  const { columns, rows, cells } = bmpToCells(BMP)
  const words = [...new Uint32Array(Uint8Array.fromBase64(cells).buffer)]
  expect([columns, rows]).toEqual([2, 2])
  expect(words.slice(0, 6)).toEqual([0x2580, 0xff0000, 0x0000ff, 0x2580, 0x00ff00, 0xffffff])
  expect(words.slice(6)).toEqual([0x2580, 0, 0x01000000, 0x2580, 0, 0x01000000])
})

// On Windows the engine hands a hook `C:\\shots\\...` for this path.
const isShot = (path: string) => path.replace(/^[A-Z]:/, '').replace(/\\/g, '/') === PATH

const stand = (on: any, env: Record<string, string>, runs: string[][] = [], cancelled = 0) => {
  on('env.get', (_: unknown, e: any) => ({ value: env[e.name] }))
  on('fs.stat', (_: unknown, e: any) => {
    if (!isShot(e.path)) return { deny: 'ENOENT' }
    return { value: { kind: 'file', size: 9, mtimeMs: 7, isLink: false, realPath: PATH } }
  })
  on('fs.read', (_: unknown, e: any) => ({ value: { base64: (isShot(e.path) ? PNG : BMP).toBase64() } }))
  on('fs.remove', () => ({ value: undefined }))
  on('process.run', (_: unknown, e: any) => {
    runs.push(e.argv)
    if (runs.length <= cancelled) return { deny: 'aborted' }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
}

test('Ghostty gets the file as an Image', async ($, on) => {
  stand(on, { TERM: 'xterm-ghostty' })
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  const image = await ui.find({ type: 'Image' })
  expect(image?.props).toMatchObject({ source: { file: PATH, format: 'png', generation: 7 } })
  await ui.unmount()
})

test('a terminal with no pixels gets cells', async ($, on) => {
  const runs: string[][] = []
  stand(on, { TERM: 'xterm-256color', WT_SESSION: 'x' }, runs)
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  expect((await ui.find({ type: 'Raster' }))?.props).toMatchObject({ columns: 2, rows: 2 })
  expect(runs.length).toBe(1)
  await ui.unmount()
})

test('a path to no file draws nothing', async ($, on) => {
  stand(on, { TERM: 'xterm-ghostty' })
  const ui = await $.ui.mount(message('Here: `/gone.png`'))
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()
})

const pane = {
  plugin: 'inline-image-preview',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'gallery',
  props: { title: 'x', isFocused: true, bodyColumns: 200, placement: 'full', scroll: { offset: 0, bodyRows: 52 }, view: {} },
} as const

test('a click on a picture opens it large, and o opens the viewer', async ($, on) => {
  const runs: string[][] = []
  const opened: any[] = []
  stand(on, { TERM: 'xterm-ghostty' }, runs)
  on('ui.open', (_: unknown, e: any) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  const small = await $.ui.mount(message(`Here: \`${PATH}\``))
  await small.press({ key: 'open-0' })
  expect(opened[0]).toMatchObject({ id: 'gallery', placement: 'full', closeOnEscape: true })

  const large = await $.ui.mount(pane)
  const before = (await small.find({ type: 'Image' }))!.props as any
  const after = (await large.find({ type: 'Image' }))!.props as any
  expect(after.source).toEqual(before.source)
  expect(after.columns > before.columns).toBe(true)
  expect(after.rows <= 50).toBe(true)
  expect(await large.find({ key: 'next' })).toBeUndefined()
  await large.press({ key: 'outside' })
  expect(runs).toEqual([['/usr/bin/open', PATH]])
  await large.unmount()
  await small.unmount()
})

test('a load that its draw cancelled runs again', async ($, on) => {
  const runs: string[][] = []
  stand(on, { TERM: 'xterm-256color' }, runs, 1)
  const first = await $.ui.mount(message(`Here: \`${PATH}\``)).catch(() => undefined)
  await first?.unmount()
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(runs.length).toBe(2)
  await ui.unmount()
})

test('no spelling of a network path is looked at', async () => {
  const hostile = [
    '\\\\evil\\s\\x.png', '//evil/s/x.png', 'file:////evil/s/x.png', 'file://///evil/s/x.png', '/%5Cevil/s/x.png',
    '%5C%5Cevil%5Cs%5Cx.png', 'file:///%5C%5Cevil/s/x.png', '\\\\?\\UNC\\evil\\s\\x.png', '\\??\\UNC\\evil\\s\\x.png',
  ]
  for (const path of hostile)
    for (const text of [`\`${path}\``, `see ${path} now`, `![a](${path})`])
      expect(imagePaths(text, '/h').filter(p => /^([a-z]{2,}:)?[\\/]{2}|^[\\/]\?\?/i.test(p))).toEqual([])
})

test('only a file that is an image by its real name is drawn or opened', async ($, on) => {
  expect(['/a/x.PNG', 'C:\\a\\x.jpg'].every(isImageFile)).toBe(true)
  expect(['/a/run.command', 'C:\\a\\x.png.bat', 'C:\\a\\run.bat:x.png'].some(isImageFile)).toBe(false)
  on('fs.stat', () => ({ value: { kind: 'file', size: 9, mtimeMs: 7, isLink: true, realPath: '/shots/run.command' } }))
  on('env.get', () => ({ value: undefined }))
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})
