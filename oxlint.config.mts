import { defineConfig } from 'oxlint';
import { oxlintPresetsOfSimple } from '@lark-apaas/fullstack-presets';

export default defineConfig({
  categories: {
    correctness: 'off',
    suspicious: 'off',
    pedantic: 'off',
    perf: 'off',
    style: 'off',
    restriction: 'off',
    nursery: 'off',
  },
  options: {
    respectEslintDisableDirectives: true,
    reportUnusedDisableDirectives: 'warn',
    typeAware: false,
    typeCheck: false,
  },
  settings: {
    'import/resolver': {
      node: { extensions: ['.js', '.jsx', '.ts', '.tsx'] },
      alias: {
        map: [
          ['@', './client/src'],
          ['@client', './client'],
          ['@server', './server'],
          ['@shared', './shared'],
        ],
        extensions: ['.js', '.jsx', '.ts', '.tsx'],
      },
    },
  },
  ignorePatterns: [
    'dist/**',
    'dist-server/**',
    'source_package/**',
    'coverage/**',
    'logs/**',
    'tmp/**',
    'temp/**',
    '.playwright-cli/**',
    '.agent/**',
    'client/src/api/gen/**',
    'server/mcp/ui/**',
    'server/database/.introspect/**',
    '**/node_modules/**',
    '**/*.d.ts',
    '**/*.js.map',
    '**/__tests__/**',
    '**/*.test.{js,jsx,ts,tsx}',
    '**/*.spec.{js,jsx,ts,tsx}',
  ],
  overrides: [
    {
      ...oxlintPresetsOfSimple.client,
      files: ['client/**/*.{ts,tsx}', 'shared/**/*.{ts,tsx}'],
    },
    oxlintPresetsOfSimple.appTsx,
    {
      ...oxlintPresetsOfSimple.server,
      files: ['server/**/*.{ts,tsx}', 'shared/**/*.{ts,tsx}'],
    },
  ],
});
