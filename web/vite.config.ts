import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// The built page carries its own Content Security Policy, because GitHub Pages can't send
// security headers. Scripts come only from this site, and the page talks only to this site
// and the Supabase project it was built for. Inline styles stay allowed for React's style
// attributes. Not applied to the dev server, which injects inline scripts.
function csp(): Plugin {
  return {
    name: 'mca-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const api = process.env.VITE_SUPABASE_URL ? new URL(process.env.VITE_SUPABASE_URL).origin : ''
      const policy = [
        "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
        "font-src 'self'", `connect-src 'self' ${api}`.trim(), "object-src 'none'", "base-uri 'self'", "form-action 'self'",
        "frame-src 'none'", "worker-src 'self'", "manifest-src 'self'",
      ].join('; ')
      return html.replace('<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />\n    <meta name="referrer" content="strict-origin-when-cross-origin" />`)
    },
  }
}

// BASE_PATH lets the app live under a sub-path, e.g. /purchase-order-system/ on GitHub Pages.
export default defineConfig({
  base: process.env.BASE_PATH || '/',
  plugins: [react(), csp()],
})
