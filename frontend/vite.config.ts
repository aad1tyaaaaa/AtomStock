import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'

// Two pages: the landing page (/) and the ERP console (/console/), which routes by real paths (/console/orders).
// Every /console path that isn't a file gets console/index.html, in dev and preview alike; public/_redirects says
// the same to the production host.
const consolePaths = (): Plugin => {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    if (req.url && /^\/console(\/[^.?]*)?(\?.*)?$/.test(req.url)) req.url = '/console/index.html'
    next()
  }
  return {
    name: 'console-paths',
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite),
  }
}

// On Vercel the console must know where the API lives, or it would quietly call localhost:4000.
if (process.env.VERCEL && !process.env.VITE_API_URL)
  throw Error('Set VITE_API_URL (your Render API URL, e.g. https://atomquest-api.onrender.com) in the Vercel project settings')

// https://vite.dev/config/
export default defineConfig({
  appType: 'mpa', // unknown paths are a 404, not a silent copy of the landing page
  plugins: [react(), consolePaths()],
  build: {
    rolldownOptions: {
      input: { landing: 'index.html', console: 'console/index.html' },
    },
  },
})
