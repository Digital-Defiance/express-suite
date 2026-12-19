/**
 * Shared Jest preset pieces for CommonJS packages that load the ESM-only suite packages
 * (express-suite-voting, express-suite-member, express-suite-pq-crypto) in tests (design decision D4).
 *
 * Usage in a package jest.config.js (CommonJS):
 *   const { esmDepsTransform, esmDepsModuleNameMapper } = require('../../jest.esm-deps.cjs');
 *   transform: { ...esmDepsTransform, '^.+\\.[tj]s$': ['ts-jest', {...}] },
 *   moduleNameMapper: { ...esmDepsModuleNameMapper, ...pathsToModuleNameMapper(...) },
 *
 * The package-specific entries must come first in `transform`, because Jest uses the first match.
 * `esmDepsModuleNameMapper` entries use `<rootDir>/../../`, which assumes the package lives in
 * `<workspace>/packages/<name>`.
 */
const swcCommonJs = (syntax) => [
  '@swc/jest',
  {
    jsc: { parser: { syntax }, target: 'es2022' },
    module: { type: 'commonjs' },
  },
];

const esmDepsTransform = {
  // Voting and member are ESM-only. Compile their tsconfig-mapped source to CommonJS.
  '^.+/digitaldefiance-express-suite-(voting|member)/src/.+[.]ts$':
    swcCommonJs('typescript'),
  // pq-crypto is consumed from its dist build (plain ESM JavaScript).
  '^.+/dist/packages/digitaldefiance-express-suite-pq-crypto/.*\\.js$':
    swcCommonJs('ecmascript'),
};

const esmDepsModuleNameMapper = {
  // ESM sources use `.js` specifiers for sibling TypeScript files.
  '^(\\.{1,2}/.*)\\.js$': '$1',
  // The pq-crypto dist build resolves its pinned noble/scure versions from the package's own
  // node_modules; the hoisted root copies are older and lack these entry points.
  '^(@scure/bip39)(.*)$':
    '<rootDir>/../digitaldefiance-express-suite-pq-crypto/node_modules/$1$2',
  '^@digitaldefiance/express-suite-pq-crypto$':
    '<rootDir>/../../dist/packages/digitaldefiance-express-suite-pq-crypto/src/index.js',
};

module.exports = { esmDepsTransform, esmDepsModuleNameMapper };
