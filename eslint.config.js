import js from '@eslint/js'
import ts from 'typescript-eslint'
export default [
  {
    ignores: ['.test-dist/**', 'dist/**', '**/.wrangler/**', 'test-results/**', 'playwright-report/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        window: 'readonly',
        AudioContext: 'readonly',
        setTimeout: 'readonly',
        navigator: 'readonly',
        document: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
      },
    },
  },
  ...ts.configs.recommended,
]
