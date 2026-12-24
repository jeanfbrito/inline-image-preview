import { expect, test } from 'claude-code/testing'
import { bmpToLines, imagePaths, pngSize, isImageFile } from './image'

const PATH = '/shots/My Project/a.png'
const png = (width: number, height: number) => {
  const head = new Uint8Array(24)
  head.set([0x89, 0x50, 0x4e, 0x47])
  new DataView(head.buffer).setUint32(16, width)
  new DataView(head.buffer).setUint32(20, height)
  return head
}
const PNG = png(1920, 1080)
const JPEG = new Uint8Array(24)
JPEG.set([0xff, 0xd8, 0xff])

// 24 bit, 8 by 16 pixels, so 2 by 2 characters: a checker, plain green; a thin left bar, a thin floor. Blue, green, red bytes, last row first.
const BMP = new Uint8Array(54 + 8 * 3 * 16)
BMP.set([0x42, 0x4d])
const bmp = new DataView(BMP.buffer)
bmp.setUint32(10, 54, true)
bmp.setInt32(18, 8, true)
bmp.setInt32(22, 16, true)
bmp.setUint16(28, 24, true)
for (let y = 0; y < 16; y++)
  for (let x = 0; x < 8; x++) {
    const [blue, green, red] = [[255, 0, 0], [0, 255, 0], [0, 0, 255]]
    const color = y < 8 ? (x > 3 ? green : x < 2 === y < 4 ? red : blue) : (x < 4 ? x < 1 : y > 13) ? red : blue
    BMP.set(color!, 54 + (15 - y) * 24 + x * 3)
  }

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
  expect(imagePaths('**out/x.png** |out/y.png|', '/h')).toEqual(['out/x.png', 'out/y.png'])
  const spaced = '/tmp/My Shots/a.png'
  for (const before of ['see https://x.com/y and ', 'png/jpeg: ', 'from /tmp/in.mov to ', 'saved:'])
    expect(imagePaths(before + spaced, '/h')).toContain(spaced)
  expect(imagePaths('and / or / x.png', '/h')).toEqual(['x.png'])
  expect(imagePaths('../s/a.png', '/h')).toEqual(['../s/a.png'])
  expect(imagePaths('D:/s/a.png', '/h')).toEqual(['D:/s/a.png'])
  expect(imagePaths('`/s/a%20b.png`', '/h')).toEqual(['/s/a%20b.png', '/s/a b.png'])
  expect(imagePaths('https://a.com/b.png', '/h').filter(p => /^http|^\/\//.test(p))).toEqual([])
})

test('a PNG header gives its size, another file none', async () => {
  expect(pngSize(PNG)).toEqual({ width: 1920, height: 1080 })
  expect(pngSize(BMP)).toBeUndefined()
})

test('a BMP becomes the blocks and colours nearest to it, equal neighbours joined', async () => {
  const [red, green, blue] = ['#ff0000', '#00ff00', '#0000ff']
  expect(bmpToLines(BMP)).toEqual([
    [
      { text: '▚', color: red, backgroundColor: blue },
      { text: '▀', color: green, backgroundColor: green },
    ],
    [{ text: '▎▂', color: red, backgroundColor: blue }],
  ])
})

test('a BMP with rows top down and alpha is drawn upright, over black', async () => {
  const bytes = new Uint8Array(54 + 4 * 4 * 16)
  const view = new DataView(bytes.buffer)
  view.setUint32(10, 54, true)
  view.setInt32(18, 4, true)
  view.setInt32(22, -16, true)
  view.setUint16(28, 32, true)
  for (let i = 0; i < 64; i++) bytes.set(i < 32 ? [0, 0, 255, 255] : [255, 0, 0, 51], 54 + i * 4)
  expect(bmpToLines(bytes).map(line => line[0]!.color)).toEqual(['#ff0000', '#000033'])
})

// On Windows the engine hands a hook `C:\\shots\\...` for a path; elsewhere it puts the folder before such a path.
const local = (path: string) => path.replace(/^.*?[A-Z]:(?=[\\/])/, '').replace(/\\/g, '/')

/** A machine with one picture; a test may change its files, and what a conversion to PNG gives. */
const stand = (on: any, env: Record<string, string>, runs: string[][] = [], cancelled = 0) => {
  const files: Record<string, { size: number; mtimeMs: number; head: Uint8Array; realPath?: string }> = {
    [PATH]: { size: 9, mtimeMs: 7, head: PNG },
  }
  const machine = { files, png: PNG, stdout: '', removed: [] as string[], envs: [] as any[] }
  on('env.get', (_: unknown, e: any) => ({ value: env[e.name] }))
  on('fs.stat', (_: unknown, e: any) => {
    const file = files[local(e.path)]
    if (!file) return { deny: 'ENOENT' }
    return { value: { kind: 'file', size: file.size, mtimeMs: file.mtimeMs, isLink: false, realPath: file.realPath ?? local(e.path) } }
  })
  on('fs.read', (_: unknown, e: any) => ({
    value: { base64: btoa(String.fromCharCode(...(files[local(e.path)]?.head ?? (e.path.endsWith('.png') ? machine.png : BMP)))) },
  }))
  on('fs.remove', (_: unknown, e: any) => {
    machine.removed.push(local(e.path))
    return { value: undefined }
  })
  on('process.run', (_: unknown, e: any) => {
    runs.push(e.argv)
    machine.envs.push(e.init?.env)
    if (runs.length <= cancelled) return { deny: 'aborted' }
    return { value: { exitCode: 0, stdout: machine.stdout, stderr: '' } }
  })
  return machine
}

test('Ghostty gets the file as an Image', async ($, on) => {
  stand(on, { TERM: 'xterm-ghostty' })
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  const image = await ui.find({ type: 'Image' })
  expect(image?.props).toMatchObject({ source: { file: PATH, format: 'png', generation: 7 } })
  await ui.unmount()
})

test('a terminal with no pixels gets blocks of coloured text', async ($, on) => {
  const runs: string[][] = []
  stand(on, { TERM: 'xterm-256color', WT_SESSION: 'x' }, runs)
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  expect((await ui.find({ type: 'Text', text: /^▚$/ }))?.props).toMatchObject({ color: '#ff0000', backgroundColor: '#0000ff' })
  expect(runs.length).toBe(1)
  await ui.press({ key: 'view-0' })
  expect(runs[1]).toEqual(['/usr/bin/open', PATH])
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
  expect(await ui.find({ type: 'Text', text: /^▚$/ })).toBeDefined()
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

test('a file that appears or changes after the first draw is drawn as it is now', async ($, on) => {
  const { files } = stand(on, { TERM: 'xterm-ghostty' })
  const shot = files[PATH]!
  const generation = async () => {
    const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
    const image = await ui.find({ type: 'Image' })
    await ui.unmount()
    return (image?.props as any)?.source.generation
  }
  delete files[PATH]
  expect(await generation()).toBeUndefined()
  files[PATH] = shot
  expect(await generation()).toBe(7)
  files[PATH] = { ...shot, mtimeMs: 8 }
  expect(await generation()).toBe(8)
})

test('a link keeps # and ? of a name', async ($, on) => {
  const { files } = stand(on, { TERM: 'xterm-ghostty' })
  files['/shots/a #1?.png'] = files[PATH]!
  const ui = await $.ui.mount(message('Here: `/shots/a #1?.png`'))
  expect((await ui.find({ type: 'Link' }))?.props).toMatchObject({ href: 'file:///shots/a%20%231%3F.png' })
  await ui.unmount()
})

test('a file over 64 MB and a picture over 100 megapixels are refused', async ($, on) => {
  const { files } = stand(on, { TERM: 'xterm-ghostty' })
  files['/shots/heavy.png'] = { size: 64 * 1024 * 1024 + 1, mtimeMs: 7, head: PNG }
  files['/shots/wide.png'] = { size: 9, mtimeMs: 7, head: png(20000, 20000) }
  for (const [path, reason] of [['/shots/heavy.png', /64 MB/], ['/shots/wide.png', /100 megapixels/]] as const) {
    const ui = await $.ui.mount(message(`Here: \`${path}\``))
    expect(await ui.find({ type: 'Text', text: reason })).toBeDefined()
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    await ui.unmount()
  }
})

test('next and previous walk the pictures and wrap', async ($, on) => {
  const { files } = stand(on, { TERM: 'xterm-ghostty' })
  files['/shots/b.png'] = files[PATH]!
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const small = await $.ui.mount(message(`Here: \`${PATH}\` and \`/shots/b.png\``))
  await small.press({ key: 'open-0' })
  const shown = async () => {
    const large = await $.ui.mount(pane)
    const image = await large.find({ type: 'Image' })
    await large.unmount()
    return (image?.props as any)?.source.file
  }
  const press = async (key: string) => {
    const large = await $.ui.mount(pane)
    await large.press({ key })
    await large.unmount()
  }
  expect(await shown()).toBe(PATH)
  await press('next')
  expect(await shown()).toBe('/shots/b.png')
  await press('next')
  expect(await shown()).toBe(PATH)
  await press('previous')
  expect(await shown()).toBe('/shots/b.png')
  await small.unmount()
})

test('a photo goes through BMP, which applies its rotation, and a refused one leaves no file', async ($, on) => {
  const runs: string[][] = []
  const machine = stand(on, { TERM: 'xterm-ghostty' }, runs)
  machine.files['/shots/p.jpg'] = { size: 9, mtimeMs: 7, head: JPEG }
  machine.png = png(20000, 20000)
  const ui = await $.ui.mount(message('Here: `/shots/p.jpg`'))
  expect(await ui.find({ type: 'Text', text: /100 megapixels/ })).toBeDefined()
  expect(runs.slice(1).map(argv => argv[3])).toEqual(['bmp', 'png'])
  expect(runs.slice(1).map(argv => argv.includes('-m'))).toEqual([true, false])
  const made = runs.slice(1).map(argv => local(argv.at(-1)!))
  expect(made.every(file => machine.removed.includes(file))).toBe(true)
  await ui.unmount()
})

test('a photo is converted once, for each width and each list of files', async ($, on) => {
  const runs: string[][] = []
  const { files, removed } = stand(on, { TERM: 'xterm-ghostty' }, runs)
  for (const name of ['p', 'q']) files[`/shots/${name}.jpg`] = { size: 9, mtimeMs: 7, head: JPEG }
  const draw = async (text: string, columns: number) => {
    const ui = await $.ui.mount({ ...message(text), viewport: { columns, rows: 40 } })
    expect(await ui.find({ type: 'Image' })).toBeDefined()
    await ui.unmount()
  }
  await draw('`/shots/p.jpg`', 80)
  await draw('`/shots/p.jpg`', 81)
  expect(runs.length).toBe(3)
  await draw('`/shots/p.jpg` `/shots/q.jpg`', 81)
  expect(runs.length).toBe(6)
  // The large BMP goes, the PNG that the terminal reads stays.
  expect(removed).toEqual(runs.map(argv => local(argv.at(-1)!)).filter(file => file.endsWith('.bmp')))
})

test('a reply shows its first four pictures', async ($, on) => {
  const { files } = stand(on, { TERM: 'xterm-ghostty' })
  for (const n of [1, 2, 3, 4, 5]) files[`/shots/${n}.png`] = files[PATH]!
  const ui = await $.ui.mount(message([1, 2, 3, 4, 5].map(n => `\`/shots/${n}.png\``).join(' ')))
  expect(await ui.find({ type: 'Link', text: /4\.png/ })).toBeDefined()
  expect(await ui.find({ type: 'Link', text: /5\.png/ })).toBeUndefined()
  await ui.unmount()
})

for (const name of ['TMUX', 'SSH_CONNECTION'])
  test(`Ghostty with ${name} set gets blocks`, async ($, on) => {
    stand(on, { TERM: 'xterm-ghostty', [name]: 'x' })
    const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
    expect(await ui.find({ type: 'Text', text: /^▚$/ })).toBeDefined()
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    await ui.unmount()
  })

test('a very thin picture keeps a side of one pixel', async ($, on) => {
  const runs: string[][] = []
  const { files } = stand(on, { TERM: 'xterm-256color' }, runs)
  files[PATH]!.head = png(1000, 1)
  const ui = await $.ui.mount(message(`Here: \`${PATH}\``))
  const at = runs[0]!.indexOf('-z')
  expect(at > 0 && runs[0]![at + 1]).toBe('1')
  await ui.unmount()
})

test('Windows converts with its own PowerShell, and paths travel in the environment', async ($, on) => {
  const runs: string[][] = []
  const machine = stand(on, { SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp' }, runs)
  machine.files['/shots/p.jpg'] = { size: 9, mtimeMs: 7, head: JPEG, realPath: 'C:\\shots\\p.jpg' }
  const ui = await $.ui.mount(message('Here: `C:\\shots\\p.jpg`'))
  expect(await ui.find({ type: 'Text', text: /^▚$/ })).toBeDefined()
  expect(runs.every(argv => argv[0] === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')).toBe(true)
  expect(runs.flat().some(arg => arg.includes('p.jpg'))).toBe(false)
  const [first, second] = machine.envs
  expect(first.IMG_IN).toBe('C:\\shots\\p.jpg')
  expect(/^C:\\Temp\/claude-inline-image-.*\.png$/.test(first.IMG_OUT)).toBe(true)
  expect(second.IMG_IN).toBe(first.IMG_OUT)
  expect(/\.bmp$/.test(second.IMG_OUT)).toBe(true)
  await ui.unmount()
})

test('a photo over 100 megapixels is refused before it is unpacked', async ($, on) => {
  const runs: string[][] = []
  const machine = stand(on, { TERM: 'xterm-ghostty' }, runs)
  machine.files['/shots/p.jpg'] = { size: 9, mtimeMs: 7, head: JPEG }
  machine.stdout = '/shots/x pixela: 1 pixelb: 1.jpg\n  pixelWidth: 30000\n  pixelHeight: 30000\n'
  const ui = await $.ui.mount(message('Here: `/shots/p.jpg`'))
  expect(await ui.find({ type: 'Text', text: /100 megapixels/ })).toBeDefined()
  expect(runs.length).toBe(1)
  await ui.unmount()
})

test('a BMP is converted to PNG in one step', async ($, on) => {
  const runs: string[][] = []
  const { files } = stand(on, { TERM: 'xterm-ghostty' }, runs)
  files['/shots/p.bmp'] = { size: 9, mtimeMs: 7, head: BMP }
  const ui = await $.ui.mount(message('Here: `/shots/p.bmp`'))
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  expect(runs.slice(1).map(argv => argv[3])).toEqual(['png'])
  await ui.unmount()
})
