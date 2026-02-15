import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { knex, Knex } from 'knex'
import { Stockpile, Repository, StockpileRollback } from '../src'

type User = {
  id: number
  name: string
  balance: number
}

class UserRepository extends Repository<User> {
  static schema: {
    id: number
    name: string
    balance: number
  }

  constructor(database: Knex) {
    super({ table: 'users', db: database })
  }
}

describe('Stockpile', () => {
  let db: Knex

  beforeEach(async () => {
    db = knex({
      client: 'sqlite3',
      connection: {
        filename: ':memory:',
      },
      useNullAsDefault: true,
    })

    await db.schema.createTable('users', (table) => {
      table.increments('id').primary()
      table.string('name')
      table.integer('balance').defaultTo(0)
    })

    await db.schema.createTable('accounts', (table) => {
      table.increments('id').primary()
      table.integer('user_id')
      table.integer('balance').defaultTo(0)
    })
  })

  afterEach(async () => {
    await db.destroy()
  })

  describe('.transaction', () => {
    describe('when executing a successful transaction', () => {
      it('commits all changes', async () => {
        await Stockpile.transaction(db, async () => {
          new UserRepository(db).write(async (table) => {
            await table.insert({ name: 'Alice', balance: 100 })
          })

          new UserRepository(db).write(async (table) => {
            await table.insert({ name: 'Bob', balance: 50 })
          })
        })

        const users = await db('users').select('*')
        expect(users).toHaveLength(2)
        expect(users[0]).toMatchObject({ name: 'Alice', balance: 100 })
        expect(users[1]).toMatchObject({ name: 'Bob', balance: 50 })
      })

      it('returns the value from the callback', async () => {
        const result = await Stockpile.transaction(db, async () => {
          const connection = Stockpile.getConnection(db)
          await connection('users').insert({ name: 'Alice' })
          return 'success'
        })

        expect(result).toBe('success')
      })
    })

    describe('when an error occurs', () => {
      it('rolls back all changes', async () => {
        await expect(
          Stockpile.transaction(db, async () => {
            const connection = Stockpile.getConnection(db)
            await connection('users').insert({ name: 'Alice' })
            throw new Error('Something went wrong')
          })
        ).rejects.toThrow('Something went wrong')

        const users = await db('users').select('*')
        expect(users).toHaveLength(0)
      })
    })

    describe('when Rollback error is thrown', () => {
      it('rolls back changes without re-throwing the error', async () => {
        const result = await Stockpile.transaction(db, async () => {
          const connection = Stockpile.getConnection(db)
          await connection('users').insert({ name: 'Alice' })
          throw new StockpileRollback()
        })

        expect(result).toBeUndefined()
        const users = await db('users').select('*')
        expect(users).toHaveLength(0)
      })
    })

    describe('with nested transactions', () => {
      it('uses the same connection by default', async () => {
        await Stockpile.transaction(db, async () => {
          const connection = Stockpile.getConnection(db)
          await connection('users').insert({ name: 'Alice' })

          await Stockpile.transaction(db, async () => {
            const connection2 = Stockpile.getConnection(db)
            await connection2('users').insert({ name: 'Bob' })
          })
        })

        const users = await db('users').select('*')
        expect(users).toHaveLength(2)
      })

      it('rolls back both levels when outer transaction fails', async () => {
        await expect(
          Stockpile.transaction(db, async () => {
            const connection = Stockpile.getConnection(db)
            await connection('users').insert({ name: 'Alice' })

            await Stockpile.transaction(db, async () => {
              const connection2 = Stockpile.getConnection(db)
              await connection2('users').insert({ name: 'Bob' })
            })

            throw new Error('Outer transaction failed')
          })
        ).rejects.toThrow('Outer transaction failed')

        const users = await db('users').select('*')
        expect(users).toHaveLength(0)
      })
    })

    describe('with requiresNew option', () => {
      it('creates a savepoint for nested transaction', async () => {
        await Stockpile.transaction(db, async () => {
          const connection = Stockpile.getConnection(db)
          await connection('users').insert({ name: 'Alice' })

          await expect(
            Stockpile.transaction(
              db,
              async () => {
                const connection2 = Stockpile.getConnection(db)
                await connection2('users').insert({ name: 'Bob' })
                throw new Error('Nested transaction failed')
              },
              { requiresNew: true }
            )
          ).rejects.toThrow('Nested transaction failed')

          // Alice should still be inserted
          const usersInTransaction = await connection('users').select('*')
          expect(usersInTransaction).toHaveLength(1)
        })

        const users = await db('users').select('*')
        expect(users).toHaveLength(1)
        expect(users[0]).toMatchObject({ name: 'Alice' })
      })
    })
  })

  describe('.getConnection', () => {
    describe('when outside a transaction', () => {
      it('returns the base database connection', () => {
        const connection = Stockpile.getConnection(db)
        expect(connection).toBe(db)
      })
    })

    describe('when inside a transaction', () => {
      it('returns the transaction connection', async () => {
        await Stockpile.transaction(db, async () => {
          const connection = Stockpile.getConnection(db)
          expect(connection).not.toBe(db)
        })
      })
    })
  })

  describe('.inTransaction', () => {
    it('returns false when outside a transaction', () => {
      expect(Stockpile.inTransaction()).toBe(false)
    })

    it('returns true when inside a transaction', async () => {
      await Stockpile.transaction(db, async () => {
        expect(Stockpile.inTransaction()).toBe(true)
      })
    })
  })
})

describe('When Stockpile is used with a global configuration', () => {
  let db: Knex

  beforeEach(async () => {
    db = knex({
      client: 'sqlite3',
      connection: {
        filename: ':memory:',
      },
      useNullAsDefault: true,
    })

    await db.schema.createTable('users', (table) => {
      table.increments('id').primary()
      table.string('name')
      table.integer('balance').defaultTo(0)
    })

    await db.schema.createTable('accounts', (table) => {
      table.increments('id').primary()
      table.integer('user_id')
      table.integer('balance').defaultTo(0)
    })

    // Configure global instance
    Stockpile.configure({ db })
  })

  afterEach(async () => {
    await db.destroy()
    Stockpile.reset()
  })

  describe('.configure', () => {
    it('sets up the global instance', () => {
      expect(() => Stockpile.getConnection()).not.toThrow()
    })
  })

  describe('.transaction without passing db', () => {
    it('uses the configured global instance', async () => {
      await Stockpile.transaction(async () => {
        const conn = Stockpile.getConnection()
        await conn('users').insert({ name: 'Alice', balance: 100 })
      })

      const users = await db('users').select('*')
      expect(users).toHaveLength(1)
      expect(users[0]).toMatchObject({ name: 'Alice', balance: 100 })
    })

    it('rolls back on error', async () => {
      await expect(
        Stockpile.transaction(async () => {
          const conn = Stockpile.getConnection()
          await conn('users').insert({ name: 'Alice' })
          throw new Error('Rollback!')
        })
      ).rejects.toThrow('Rollback!')

      const users = await db('users').select('*')
      expect(users).toHaveLength(0)
    })

    it('returns the callback result', async () => {
      const result = await Stockpile.transaction(async () => {
        return 'success'
      })
      expect(result).toBe('success')
    })
  })

  describe('.getConnection without passing db', () => {
    it('returns the configured database outside transaction', () => {
      const conn = Stockpile.getConnection()
      expect(conn).toBe(db)
    })

    it('returns the transaction connection inside transaction', async () => {
      await Stockpile.transaction(async () => {
        const conn = Stockpile.getConnection()
        expect(conn).not.toBe(db)
      })
    })
  })
})

describe('When Stockpile is used with an instance', () => {
  let primaryDb: Knex
  let analyticsDb: Knex

  beforeEach(async () => {
    primaryDb = knex({
      client: 'sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    })

    analyticsDb = knex({
      client: 'sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    })

    await primaryDb.schema.createTable('users', (table) => {
      table.increments('id').primary()
      table.string('name')
    })

    await analyticsDb.schema.createTable('events', (table) => {
      table.increments('id').primary()
      table.string('event_type')
    })
  })

  afterEach(async () => {
    await primaryDb.destroy()
    await analyticsDb.destroy()
  })

  it('supports multiple Stockpile instances', async () => {
    const primary = new Stockpile({ db: primaryDb })
    const analytics = new Stockpile({ db: analyticsDb })

    await primary.transaction(async () => {
      const conn = primary.getConnection()
      await conn('users').insert({ name: 'Alice' })
    })

    await analytics.transaction(async () => {
      const conn = analytics.getConnection()
      await conn('events').insert({ event_type: 'click' })
    })

    const users = await primaryDb('users').select('*')
    const events = await analyticsDb('events').select('*')

    expect(users).toHaveLength(1)
    expect(events).toHaveLength(1)
  })

  it('works with repository instances', async () => {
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

    const userRepo = new UserRepository()
    const eventRepo = new EventRepository()

    await primary.transaction(async () => {
      await userRepo.create({ name: 'Alice' })
    })

    await analytics.transaction(async () => {
      await eventRepo.create({ event_type: 'click' })
    })

    const users = await primaryDb('users').select('*')
    const events = await analyticsDb('events').select('*')

    expect(users).toHaveLength(1)
    expect(events).toHaveLength(1)
  })
})
