# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What is Stockpile?

A Rails-inspired transaction management library for Node.js using Knex. It uses `AsyncLocalStorage` to propagate transaction context across async operations, so repositories automatically participate in transactions without explicit passing of transaction objects.

## Commands

- **Build:** `npm run build` (uses tsdown, outputs ESM + CJS + DTS to `dist/`)
- **Test:** `npm test` (runs `vitest run`)
- **Test watch:** `npm run test:watch`
- **Test single file:** `npx vitest run test/stockpile.test.ts`
- **Test single case:** `npx vitest run -t "test name pattern"`
- **Type check:** `npm run type-check`
- **Lint:** `npm run lint` (eslint on .ts files)
- **Lint fix:** `npm run lint:fix`
- **Format:** `npm run format` (prettier)
- **Format check:** `npm run format:check`

## Architecture

The library is split across three source files, re-exported through `src/index.ts`:

- **`src/stockpile.ts`** — `Stockpile` class managing transactions. Has both static methods (using a global singleton set via `Stockpile.configure()`) and instance methods (for multi-database setups). Transaction context is stored in a module-level `AsyncLocalStorage<TransactionContext>` instance shared across all Stockpile instances.
- **`src/repository.ts`** — `Repository` abstract base class for table-specific repositories. Resolves its DB connection from: an explicit `stockpile` instance, an explicit `db` Knex instance, or the global Stockpile singleton (in that priority order). Provides Rails-inspired convenience methods (`all`, `find`, `findBy`, `where`, `first`, `last`, `count`, `exists`, `pluck`, `create`, `updateAll`, `destroyBy`, `destroyAll`) plus `query(cb)`/`write(cb)` escape hatches for full Knex query builder access.
- **`src/errors.ts`** — `StockpileRollback` (rollback without re-throwing, mirrors `ActiveRecord::Rollback`) and `RecordNotFound` (thrown by `find(id)`, mirrors `ActiveRecord::RecordNotFound`).

Key design detail: `Stockpile.transaction()` has overloaded static signatures — it accepts either `(callback, options?)` using the global instance, or `(db, callback, options?)` for backwards-compatible explicit DB passing.

## Code Style

- TypeScript strict mode with `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`
- Prettier: no semicolons, single quotes, 100 char line width, trailing commas (es5)
- ESLint enforces `consistent-type-imports` (use `import type` for type-only imports)
- Unused variables must be prefixed with `_`
- Tests use in-memory SQLite via `sqlite3` and vitest globals (no need to import `describe`, `it`, `expect`)
