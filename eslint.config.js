//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'

export default [
  {
    ignores: [
      '*.config.js',
      '.output/**',
      '.playwright-cli/**',
      '**/types/database.ts',
      'convex/_generated/**',
    ],
  },
  {
    files: ['src/components/**/*.tsx', 'src/routes/**/*.tsx'],
    ignores: [
      'src/components/ui/**',
      'src/components/app-surface.tsx',
      'src/components/component-example.tsx',
      'src/theme/**',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXAttribute[name.name='className'] Literal[value=/var\\(--glotcap-/]",
          message:
            'Use semantic classes from `@/theme/semantic` instead of raw `--glotcap-*` tokens in feature surfaces.',
        },
      ],
    },
  },
  ...tanstackConfig,
  {
    // ESLint 10 defaults `checkRelationalComparisons` to false. Keep the
    // repository's prior effective behaviour at the same error severity.
    rules: {
      'no-constant-binary-expression': [
        'error',
        { checkRelationalComparisons: true },
      ],
    },
  },
  {
    // @tanstack/eslint-config 0.5.0 classifies `@/` specifiers as internal via
    // `import-x/internal-regex`, which changes import/order group assignment
    // relative to the rule set this repository already satisfies. Restore the
    // prior effective classification; rule severities and options are unchanged.
    settings: {
      'import-x/internal-regex': null,
    },
  },
]
