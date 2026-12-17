import { readFileSync } from 'node:fs'
export function styles() {
  let css = readFileSync(new URL('style.css', import.meta.url), 'utf8')
  for (const name of ['latin', 'cyrillic']) {
    const font = readFileSync(new URL('fonts/manrope-' + name + '-wght-normal.woff2', import.meta.url))
    css = css.replace('@' + name + '@', 'data:font/woff2;base64,' + font.toString('base64'))
  }
  return css
}
