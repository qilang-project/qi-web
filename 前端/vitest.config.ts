import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    // runtime.css / app-runtime.css 靠 esbuild define 注入，测试里用不到，给个空串顶上
  },
  define: {
    __QI_RUNTIME_CSS__: '""',
    __QI_APP_CSS__: '""',
  },
});
