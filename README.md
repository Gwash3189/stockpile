# Stockpile

Stockpile brings simplicity database interactions in Nodejs. It sits on top of [Knex](https://knexjs.org/) and uses `AsyncLocalStorage` to propagate transactions automatically.

## Installation

```bash
npm install stockpile knex

# Plus your database driver
npm install pg        # PostgreSQL
npm install mysql2    # MySQL
npm install sqlite3   # SQLite
```

## Getting Started

### 1. Connect to Your Database

Stockpile uses Knex for database connections. Configure it once at startup:

```typescript
import { knex } from 'knex'
import { Stockpile } from 'stockpile'

const db = knex({
  client: 'pg',
  connection: {
    host: 'localhost',
    user: 'your_user',
    password: 'your_password',
    database: 'your_database',
  },
})

Stockpile.configure({ db })
```

That's your global configuration done. Every repository you create from now on will use this connection automatically.

### 2. Create a Repository

A repository maps to a single table, just like an ActiveRecord model maps to a table. Extend the `Repository` class and tell it which table to use:

```typescript
import { Repository } from 'stockpile'

interface User {
  id: number
  name: string
  email: string
  balance: number
}

class UserRepository extends Repository<User> {
  constructor() {
    super({ table: 'users' })
  }
}

const userRepo = new UserRepository()
```

Notice there's no need to pass a database connection — the repository picks it up from `Stockpile.configure()` automatically.

### 3. Query Your Data

Stockpile gives you a set of convenience methods that mirror ActiveRecord's query interface:

```typescript
// Fetch all users
const users = await userRepo.all()

// Find by primary key — throws RecordNotFound if missing
const alice = await userRepo.find(1)

// Find by attributes — returns undefined if not found
const bob = await userRepo.findBy({ name: 'Bob' })

// Filter with conditions
const activeUsers = await userRepo.where({ active: true })

// First and last (ordered by primary key)
const newest = await userRepo.last()
const oldest = await userRepo.first()d
```

### 4. Create, Update, and Delete

```typescript
// Create a record
const user = await userRepo.create({ name: 'Alice', email: 'alice@example.com', balance: 100 }).returning('*')

// Update matching records
await userRepo.updateAll({ name: 'Alice' }, { balance: 200 })

// Delete matching records
await userRepo.destroyBy({ name: 'Alice' })

// Delete everything
await userRepo.destroyAll()
```

### 5. Wrap It in a Transaction

This is where Stockpile really shines. Wrap any set of operations in a transaction and they all commit together — or all roll back on error:

```typescript
await Stockpile.transaction(async () => {
  await userRepo.create({ name: 'Alice', balance: 100 })
  await accountRepo.create({ user_id: 1, balance: 50 })

  // If anything throws, both inserts are rolled back
})
```

You don't pass the transaction to each repository. Stockpile handles that behind the scenes using `AsyncLocalStorage`.

## Querying in Depth

### Convenience Methods

| Stockpile | Returns |
|-----------|-------|
| `userRepo.all()` | All records |
| `userRepo.find(1)` | Record or throws `RecordNotFound` |
| `userRepo.findBy({ name: 'Alice' })` | Record or `undefined` |
| `userRepo.where({ active: true })` | Array of matching records |
| `userRepo.first()` | First record by primary key |
| `userRepo.last()` | Last record by primary key |
| `userRepo.count()` | Total count |
| `userRepo.count({ active: true })` | Filtered count |
| `userRepo.exists({ email: 'a@b.com' })` | `true` or `false` |
| `userRepo.pluck('name')` | Array of column values |
| `userRepo.create({ name: 'Alice' })` | The created record |
| `userRepo.updateAll(conditions, data)` | Number of affected rows |
| `userRepo.destroyBy({ name: 'Alice' })` | Number of deleted rows |
| `userRepo.destroyAll()` | Number of deleted rows |

### Going Beyond Convenience Methods

For anything more complex, use `query()` for reads and `write()` for mutations. These give you direct access to the Knex query builder scoped to your table:

```typescript
// Complex reads
const richUsers = await userRepo.query(q =>
  q.where('balance', '>', 1000).orderBy('name').limit(10)
)

const search = await userRepo.query(q =>
  q.where('name', 'like', '%alice%').whereNot({ archived: true })
)

// Complex writes
await userRepo.write(q =>
  q.where('balance', '<', 0).update({ flagged: true })
)

const updated = await userRepo.write(q =>
  q.where({ id: 1 }).update({ balance: 200 }).returning('*')
)
```

You can return the Knex builder directly — no need for `async`/`await` inside the callback:

```typescript
// These are equivalent
const users = await userRepo.query(q => q.where({ active: true }))
const users = await userRepo.query(async q => await q.where({ active: true }))
```

The `query()` method respects transactions (read-your-writes) and read replicas, just like the convenience methods do. The `write()` method always goes to the primary connection.

## Transactions

### Basic Transactions

Wrap operations in `Stockpile.transaction()`. If the callback completes successfully, everything commits. If it throws, everything rolls back:

```typescript
try {
  await Stockpile.transaction(async () => {
    await userRepo.create({ name: 'Alice', balance: 100 })
    await accountRepo.create({ user_id: 1, balance: 50 })

    throw new Error('Something went wrong')
  })
} catch (error) {
  // Both inserts are rolled back
  // The error is re-thrown so you can handle it
}
```

### Nested Transactions

By default, nesting a `Stockpile.transaction()` inside another one just joins the outer transaction.

```typescript
await Stockpile.transaction(async () => {
  await userRepo.create({ name: 'Alice' })

  // This joins the outer transaction, not a new one
  await Stockpile.transaction(async () => {
    await userRepo.create({ name: 'Bob' })
  })

  // Both Alice and Bob commit (or roll back) together
})
```

If you need a genuinely independent sub-transaction, use `requiresNew: true` to create a savepoint.

```typescript
await Stockpile.transaction(async () => {
  await userRepo.create({ name: 'Alice' })

  try {
    await Stockpile.transaction(async () => {
      await userRepo.create({ name: 'Bob' })
      throw new Error('Oops!')
    }, { requiresNew: true })
  } catch {
    // Bob is rolled back, Alice is unaffected
  }
})
// Only Alice is created
```

### Silent Rollback

Sometimes you want to roll back without raising an error. Throw `StockpileRollback` to trigger a rollback without re-throwing:

```typescript
import { StockpileRollback } from 'stockpile'

const result = await Stockpile.transaction(async () => {
  await userRepo.create({ name: 'Alice' })

  if (someCondition) {
    throw new StockpileRollback()
  }

  return 'success'
})

// result is undefined — no error thrown, but Alice was NOT created
```

### Multi-Repository Transactions

All repositories automatically join the same transaction. There's nothing extra to wire up:

```typescript
const userRepo = new UserRepository()
const accountRepo = new AccountRepository()

await Stockpile.transaction(async () => {
  const user = await userRepo.create({ name: 'Alice', balance: 100 })
  await accountRepo.create({ user_id: user.id, balance: 50 })
  await userRepo.updateAll({ id: user.id }, { balance: 150 })

  // All three operations commit together
})
```

## Read Replicas

If your application has a read replica, Stockpile can automatically route read queries to it:

```typescript
Stockpile.configure({
  db: primaryDb,
  readerDb: replicaDb,
})
```

With this configured:

- **Outside a transaction**, `query()` and all read methods (`all`, `find`, `findBy`, `where`, etc.) hit the replica.
- **Inside a transaction**, everything goes through the primary connection so you always see your own writes.
- **`write()`** and all write methods always use the primary connection.

```typescript
// Reads from the replica
const users = await userRepo.all()

await Stockpile.transaction(async () => {
  await userRepo.create({ name: 'Alice' })

  // Reads from primary — sees Alice even though she's not committed yet
  const alice = await userRepo.findBy({ name: 'Alice' })
})
```

## Multiple Databases

For applications that connect to more than one database, create separate Stockpile instances instead of using the global configuration:

```typescript
const primary = new Stockpile({ db: primaryDb })
const analytics = new Stockpile({ db: analyticsDb })

class UserRepository extends Repository {
  constructor() {
    super({ table: 'users', stockpile: primary })
  }
}

class EventRepository extends Repository {
  constructor() {
    super({ table: 'events', stockpile: analytics })
  }
}

// Each repository transacts against its own database
await primary.transaction(async () => {
  await userRepo.create({ name: 'Alice' })
})

await analytics.transaction(async () => {
  await eventRepo.create({ event_type: 'signup' })
})
```

## Error Handling

Stockpile provides two error classes:

**`RecordNotFound`** is thrown when `find(id)` can't locate a record, just like `ActiveRecord::RecordNotFound`:

```typescript
import { RecordNotFound } from 'stockpile'

try {
  await userRepo.find(999)
} catch (error) {
  if (error instanceof RecordNotFound) {
    // "Record not found in 'users' with id=999"
  }
}
```

**`StockpileRollback`** triggers a transaction rollback without re-throwing, just like `ActiveRecord::Rollback`:

```typescript
import { StockpileRollback } from 'stockpile'

await Stockpile.transaction(async () => {
  await userRepo.create({ name: 'Alice' })
  throw new StockpileRollback() // Rolls back silently
})
// No error thrown, Alice is NOT created
```

## Configuration Reference

### `Stockpile.configure(config)`

| Option | Type | Description |
|--------|------|-------------|
| `db` | `Knex` | Primary database connection (required) |
| `readerDb` | `Knex` | Read replica connection (optional) |

### Repository Constructor

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `table` | `string` | — | Table name (required) |
| `primaryKey` | `string` | `'id'` | Primary key column name |
| `stockpile` | `Stockpile` | — | Stockpile instance to use |
| `db` | `Knex` | — | Direct Knex connection |
| `readerDb` | `Knex` | — | Read replica connection |

If neither `stockpile` nor `db` is provided, the repository falls back to the global instance set by `Stockpile.configure()`.

## TypeScript

Stockpile is written in TypeScript. Pass your record type to `Repository` for fully typed queries:

```typescript
interface User {
  id: number
  name: string
  balance: number
}

class UserRepository extends Repository<User> {
  constructor() {
    super({ table: 'users' })
  }
}

const userRepo = new UserRepository()

// All return types are inferred from User
const user = await userRepo.find(1)        // User
const users = await userRepo.where({ name: 'Alice' }) // User[]
const names = await userRepo.pluck('name') // string[]
```

## License

MIT
