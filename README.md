# inline-image-preview

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Claude Code mod](https://img.shields.io/badge/Claude%20Code-mod-d97757.svg)](https://code.claude.com/docs/en/plugins/mods/overview)

**A Claude Code mod that shows images in the terminal.** When Claude names an image file in a reply, you see the picture under the reply, not only its path. Click the picture to see it in a full-window gallery.

![A Claude Code reply in the terminal. It names two files, and each picture is drawn below the text with its file name as a link.](docs/inline.png)

## What you need

- **macOS or Windows.** Linux is not supported yet.
- **Claude Code 2.1.292 or later**, in a terminal. To see your version, run `claude --version`.
- **Any terminal.** The terminal decides how the picture looks:
  - [Ghostty](https://ghostty.org) on macOS shows the real picture. kitty uses the same method, but it is not tested.
  - Apple Terminal, Windows Terminal and most others show the picture as colored blocks, with a button that opens the real one. tmux and SSH also give colored blocks.
- **The fullscreen layout of Claude Code**, only for clicks and the gallery. To turn it on, type `/tui fullscreen`.

You do not need to install other tools. The mod uses what macOS and Windows include. See [the full list of terminals](#where-it-runs).

## Install

At the prompt of Claude Code in a terminal:

```
/plugin install inline-image-preview --marketplace jeanfbrito/inline-image-preview
```

Answer `y` to add the marketplace, then select a scope. The mod starts at once.

From a shell:

```sh
claude plugin install inline-image-preview --marketplace jeanfbrito/inline-image-preview
```

The mod has no settings.

### Update

```sh
claude plugin marketplace update inline-image-preview
claude plugin update inline-image-preview@inline-image-preview
```

Then start a new session. To see the version that you have, run `claude plugin list`. The changes of each version are in the [releases](https://github.com/jeanfbrito/inline-image-preview/releases).

### Uninstall

Type `/plugin uninstall` and select the mod, or run this command in a shell:

```sh
claude plugin uninstall inline-image-preview@inline-image-preview
```

## Use

Ask Claude for something that makes an image: a screenshot, a chart, a render. If the reply has the path, the picture appears. To try it now, send this message with the path of an image that you have:

```
Reply with only this path: ~/Pictures/example.png
```

The mod reads PNG, JPEG, GIF and BMP files, and on macOS also WebP. A GIF shows as a still picture, and a photo that the camera stored on its side shows upright. Paths can be absolute, relative to the project, or start with `~`. They can contain spaces, and Windows paths work. A reply shows its first four pictures. If a file changes, the next draw of the reply shows the new picture.

### The gallery

![The gallery fills the terminal window with one picture. Below it are the controls: previous, next, open in viewer and close.](docs/gallery.png)

Click a picture to open the gallery. Where the picture is drawn with colored blocks, use the two buttons below it. `[ open bigger ]` opens the gallery. `[ open in viewer ]` opens the file in the image viewer of your system.

| Key | Action |
| --- | --- |
| `n` / `p` | Show the next or the earlier picture of the session |
| `o` | Open the file in the image viewer of your system |
| `q` or Escape | Go back to the chat |

Clicks need the fullscreen layout of Claude Code. To turn it on, type `/tui fullscreen`.

## Where it runs

| Terminal | Picture | Tested |
| --- | --- | --- |
| Ghostty on macOS | Full quality | Yes |
| kitty on macOS | Full quality, through the same graphics protocol | No |
| Apple Terminal | Colored blocks | Pictures yes, clicks no |
| Windows Terminal | Colored blocks | Yes |
| Other terminals (iTerm2, VS Code), tmux, SSH | Colored blocks | No |

Claude Code 2.1.358 is the version used for the tests. Mods are a new feature, and their API can change between versions.

Linux is not supported yet. The mod converts files with tools that only macOS and Windows include.

Windows Terminal shows real pictures only through Sixel, and the mod API has no Sixel output. In a terminal with colored blocks, for each character, the mod selects the block shape and the two colors that fit the picture best. You can recognize the scene, but you cannot read small text. Click `[ open in viewer ]` to see the real picture.

![A picture drawn with colored blocks, as Windows Terminal shows it, with the open bigger and open in viewer buttons below it.](docs/windows-terminal.png)

## What it can reach

A mod runs with your user permissions, so read this before you install one. The code is in [`hooks/`](hooks).

| Access | Purpose |
| --- | --- |
| Reads image files that a reply names | To draw them. This occurs without a permission prompt. The mod does not send the picture to Claude. |
| Runs `/usr/bin/sips` or Windows PowerShell | To convert and resize pictures |
| Runs `/usr/bin/open` or PowerShell `Invoke-Item` | Only when you click `[ open in viewer ]` or press `o` |
| Writes to the temporary folder | Converted copies of pictures. In Ghostty and kitty they stay there until the system cleans the folder. |
| Network | The mod makes no network requests |

The text of a reply can come from a file or a page that you do not control. For this reason, the mod:

- ignores network paths such as `\\server\share\x.png`, also when they are encoded. On Windows, a look at such a path can send your login hash to that server.
- follows links, and draws or opens a file only if the real file has an image extension.
- starts system tools by their full path.
- refuses files larger than 64 MB and pictures larger than 100 megapixels. On Windows, for formats other than PNG, it checks the pixel count after the conversion.

Some risk stays. macOS, Windows or your terminal decodes each picture automatically, so a defect in those decoders applies here too. To report a security problem, use a [private advisory](https://github.com/jeanfbrito/inline-image-preview/security/advisories/new).

## Troubleshooting

| What you see | Cause |
| --- | --- |
| Only the path | The file does not exist at that path, its type is not supported, the reply names more than four pictures, or the session started before you installed the mod |
| `Not drawn:` and a reason | The file is damaged, too large, or not an image, or it is a WebP file on Windows |
| A click does nothing | The fullscreen layout is off. Type `/tui fullscreen`. |
| Colored blocks in Ghostty or kitty | The session runs in tmux or through SSH |
| A PNG on its side | The file has an EXIF rotation, which the mod applies to other formats but not yet to PNG |
| An empty box in an old chat | The system removed the converted copy from the temporary folder. Start the session again. |

## Develop

```sh
git clone https://github.com/jeanfbrito/inline-image-preview
claude --plugin-dir ./inline-image-preview   # run it for one session
claude plugin test ./inline-image-preview    # run the tests
claude plugin validate --strict ./inline-image-preview
```

The pictures on this page are sample data, painted from the terminal output of real Claude Code sessions.

## License

[MIT](LICENSE)
