import { styles } from '../ui/assets.js'
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
const html = readFileSync('ui/index.html', 'utf8')
const style = styles()
const js = (
  await build({
    entryPoints: ['ui/preview.js'],
    bundle: true,
    format: 'iife',
    target: 'es2023',
    write: false,
    charset: 'utf8'
  })
).outputFiles[0].text
const csp =
  '<meta http-equiv="Content-Security-Policy" content="default-src \u0027none\u0027; script-src \u0027unsafe-inline\u0027; style-src \u0027unsafe-inline\u0027; font-src data:; connect-src \u0027none\u0027; form-action \u0027none\u0027; base-uri \u0027none\u0027">'
const result = html
  .replace('<link rel="stylesheet" href="/style.css">', () => csp + '<style>' + style + '</style>')
  .replace(
    '<script type="module" src="/app.js"></script>',
    () => '<script>' + js.replaceAll('</script', '<\\/script') + '</script>'
  )
writeFileSync('PREVIEW.html', result)
console.log('Готово • PREVIEW.html')
