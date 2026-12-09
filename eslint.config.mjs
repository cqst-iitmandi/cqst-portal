import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

/**
 * CQST Portal — ESLint flat config (ESLint 10).
 *
 * eslint-config-next 16 ships native flat-config arrays, so FlatCompat is
 * unnecessary. Type-aware linting is intentionally not enabled: no rule needs
 * a project service, and `npm run typecheck` already covers type-level checks.
 */
const asArray = (value) => (Array.isArray(value) ? value : [value])

const sharedRules = {
  // console.warn / console.error are allowed; stray logging is not.
  'no-console': ['warn', { allow: ['warn', 'error'] }],
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'prefer-const': 'error',
  'no-var': 'error',
}

const unusedVars = {
  argsIgnorePattern: '^_',
  varsIgnorePattern: '^_',
  caughtErrorsIgnorePattern: '^_',
  ignoreRestSiblings: true,
}

const config = defineConfig([
  ...asArray(nextVitals),
  ...asArray(nextTs),

  {
    files: ['**/*.{js,mjs,cjs}'],
    rules: {
      ...sharedRules,
      'no-unused-vars': ['warn', unusedVars],
    },
  },

  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      ...sharedRules,
      // Type-aware rules stay off until a project-service config exists.
      '@typescript-eslint/no-floating-promises': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', unusedVars],
    },
  },

  {
    // Operational scripts talk to a human on a terminal; console is the point.
    files: ['scripts/**/*.{js,mjs,cjs}'],
    rules: {
      ...sharedRules,
      'no-console': 'off',
      'no-unused-vars': ['warn', unusedVars],
    },
  },

  globalIgnores(['.next/**', 'node_modules/**', 'dist/**', 'coverage/**', 'public/**']),
])

export default config
