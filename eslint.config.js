import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['node_modules/**', 'data/**', 'coverage/**', 'leetkob-eval/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      'no-console': ['error', { allow: ['error', 'warn'] }],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    // The screens: plain browser scripts. common.js defines Lk; the page scripts use it.
    files: ['public/**/*.js', 'ops/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
  {
    files: ['public/**/*.js', 'ops/**/*.js'],
    ignores: ['public/common.js'],
    languageOptions: { globals: { Lk: 'readonly' } },
  },
  {
    // The load test prints its report on stdout: that output is the product of the script.
    files: ['load/**/*.mjs'],
    rules: { 'no-console': 'off' },
  },
);
