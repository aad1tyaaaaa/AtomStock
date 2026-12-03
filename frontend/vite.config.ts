import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// Two pages: the landing page (/) and the ERP console (/console/).
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      input: { landing: 'index.html', console: 'console/index.html' },
    },
  },
})
