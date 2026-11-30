// Checks on the built site (run `npm run build` first; CI does). With dist/404.html present, Cloudflare Pages answers
// every path that has no file of its own with 404, so a route that loses its HTML file would vanish from the site.
// These tests keep every sitemap route backed by a file and keep the 404 page out of search results.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const dist = path.resolve(import.meta.dirname, '../dist')
const read = (file: string) => readFileSync(path.join(dist, file), 'utf8')

test('dist/404.html exists, says noindex and has no canonical link', () => {
  assert.ok(existsSync(path.join(dist, '404.html')), 'dist/404.html missing: unknown paths would answer 200 with the home page')
  const html = read('404.html')
  assert.match(html, /<title>Page not found · Equito<\/title>/)
  assert.match(html, /<meta name="robots" content="noindex" \/>/)
  assert.doesNotMatch(html, /rel="canonical"/)
  assert.match(html, /<div id="root"><\/div>/, 'the 404 page still mounts the app')
})

test('before launch there is no /token page and no holder price in the static facts', () => {
  const ca = readFileSync(path.resolve(import.meta.dirname, '../src/data/token.ts'), 'utf8').match(/^export const TOKEN_ADDRESS: string = '([^']*)'/m)?.[1]
  if (ca) return // launched: the sitemap test covers /token
  assert.ok(!existsSync(path.join(dist, 'token.html')), 'dist/token.html exists before the CA is set')
  assert.doesNotMatch(read('index.html'), /pay half|2,000,000/i)
})

test('every sitemap route has its own HTML file with a matching canonical link', () => {
  const urls = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
  assert.ok(urls.length > 5, 'sitemap lists the routes')
  for (const url of urls) {
    const route = new URL(url).pathname
    const file = route === '/' ? 'index.html' : `${route.slice(1)}.html`
    assert.ok(existsSync(path.join(dist, file)), `${route} has no ${file}: it would answer 404`)
    assert.ok(read(file).includes(`<link rel="canonical" href="${url}" />`), `${file} canonical is not ${url}`)
  }
})
