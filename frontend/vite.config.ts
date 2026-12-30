import { defineConfig } from 'vite'

// Local development and build acceptance use the same-origin proxy. The
// production gateway must separately route /portal-api to the backend.
const proxy = { '/portal-api': { target: 'http://127.0.0.1:8000', changeOrigin: false } }

export default defineConfig({ server: { proxy }, preview: { proxy } })
