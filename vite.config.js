import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: { host: '127.0.0.1' },
  // 如果 .wasm / emcc 胶水 js 放在 public/ 下，走根路径即可；无需特殊配置
})
