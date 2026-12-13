export type Gallery = { paths: string[]; index: number }

declare module 'claude-code' {
  interface PluginState {
    'inline-image-preview': { gallery: Shaped<Gallery> }
  }
}
