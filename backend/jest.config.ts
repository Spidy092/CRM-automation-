import type { Config } from 'jest';

const config: Config = {
  testEnvironment: 'node',
  rootDir: 'src',
  setupFilesAfterEnv: ['<rootDir>/../jest.setup.ts'],
  testMatch: ['**/*.test.ts', '**/*.spec.ts'],
  testPathIgnorePatterns: [
    String.raw`campaignLaunch\.worker\.integration\.test\.ts$`,
    'campaigns\\.durable\\.integration\\.test\\.ts$',
    'migrations\\.chain\\.integration\\.test\\.ts$',
  ],
  collectCoverageFrom: ['**/*.ts', '!**/*.d.ts', '!**/index.ts', '!**/*.test.ts', '!**/*.spec.ts'],
  coverageThreshold: process.env.CI
    ? {
        global: {
          branches: 60,
          functions: 70,
          lines: 70,
          statements: 70,
        },
      }
    : undefined,
  moduleNameMapper: {
    '^@shared/(.*)$': '<rootDir>/shared/$1',
    '^@modules/(.*)$': '<rootDir>/modules/$1',
    '^@workers/(.*)$': '<rootDir>/workers/$1',
    '^@webhooks/(.*)$': '<rootDir>/webhooks/$1',
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.test.json' }],
  },
};

export default config;
