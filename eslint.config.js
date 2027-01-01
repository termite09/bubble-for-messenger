const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  { ignores: ['dist/**', 'node_modules/**'] },
  {
    files: ['src/main/**/*.js', 'src/lib/**/*.js', 'test/**/*.js', '*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } },
  },
  {
    // The pages: browsers, plus what each preload puts on window.
    files: ['src/renderer/*-renderer.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        bubbleApi: 'readonly',
        settingsApi: 'readonly',
        shieldApi: 'readonly',
        dismissApi: 'readonly',
        createDrafts: 'readonly', // drafts.js, loaded before bubble-renderer.js
        createBannerQueue: 'readonly', // banner-queue.js, likewise
        bannerTime: 'readonly',
        isComposing: 'readonly', // keys.js, likewise
        startsDrag: 'readonly',
      },
    },
  },
  {
    // A plain script the bubble page loads, which the tests also require.
    files: ['src/renderer/drafts.js', 'src/renderer/banner-queue.js', 'src/renderer/keys.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser, module: 'writable' },
    },
  },
  {
    files: ['src/renderer/*-preload.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    rules: {
      'no-unused-vars': [
        'error',
        { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];
