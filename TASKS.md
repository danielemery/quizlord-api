# Migrate from ESLint to oxlint

`typescript-eslint` does not support TypeScript 7 (peer range `<6.1.0`), which blocks the TypeScript
major bump. oxlint's type-aware rules run on TypeScript 7 itself. Biome was rejected because its
`noFloatingPromises` rule misses Prisma calls.

Verify with `npm run lint`, `npm run test:ci` and `npm run build`.

- [x] Replace ESLint with oxlint, keeping the existing rules as errors. Prettier is now run directly
      by `npm run lint`.
- [ ] Triage the 8 warnings from oxlint's default `correctness` rules, then raise that category from
      `warn` to `error` in `.oxlintrc.json`.
      Keep the "useless" defaults in `quiz.gql.ts` and `user.gql.ts`: clients can omit those arguments, so
      make the argument types optional instead. The other warnings have no known behaviour impact.
- [ ] Delete this file.

Follow-up on its own branch: bump `typescript` to 7. Build, typecheck and tests passed on 7.1.2 in a
trial with no source or tsconfig changes.
