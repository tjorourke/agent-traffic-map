// The screen tests (React Native Testing Library). The plain TypeScript tests in
// test/ run under node --test and need none of this.
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/test-ui/**/*.test.tsx'],
}
