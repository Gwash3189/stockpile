import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { knex, Knex } from 'knex'
import { Stockpile, Repository, RecordNotFound } from '../src'

describe('Repository', () => {
  let db: Knex
  let userRepo: UserRepository
  let accountRepo: AccountRepository

  type User = {
    id: number
    name: string
    balance: number
  }

  class UserRepository extends Repository<User> {
    constructor() {
      super({ table: 'users' })
    }
  }

  class AccountRepository extends Repository {
    constructor() {
      super({ table: 'accounts' })
    }
  }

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

    Stockpile.configure({ db })

    userRepo = new UserRepository()
    accountRepo = new AccountRepository()
  })

  afterEach(async () => {
    await db.destroy()
  })

  describe('#query', () => {
    beforeEach(async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])
    })

    describe('when outside a transaction', () => {
      it('reads from the main database', async () => {
        const result = await userRepo.query((q) => q.where({ name: 'Alice' }).first())
        expect(result).toMatchObject({ name: 'Alice', balance: 100 })
      })

      it('allows returning the builder directly (no async needed)', async () => {
        const users = await userRepo.query((q) => q.where('balance', '>', 60))
        expect(users).toHaveLength(1)
        expect(users[0]).toMatchObject({ name: 'Alice' })
      })
    })

    describe('when inside a transaction', () => {
      it('sees uncommitted changes from the transaction', async () => {
        await Stockpile.transaction(db, async () => {
          await userRepo.write((q) => q.where({ name: 'Alice' }).update({ balance: 200 }))

          const result = await userRepo.query((q) => q.where({ name: 'Alice' }).first())
          expect(result).toMatchObject({ name: 'Alice', balance: 200 })
        })
      })
    })
  })

  describe('#write', () => {
    describe('when outside a transaction', () => {
      it('executes the write operation immediately', async () => {
        const result = await userRepo.write((q) =>
          q.insert({ name: 'Alice', balance: 100 }).returning('*')
        )

        expect(result).toEqual([{ id: 1, name: 'Alice', balance: 100 }])

        const users = await db('users').select('*')
        expect(users).toHaveLength(1)
        expect(users[0]).toMatchObject({ name: 'Alice', balance: 100 })
      })
    })

    describe('when inside a transaction', () => {
      it('uses the transaction connection', async () => {
        await Stockpile.transaction(db, async () => {
          await userRepo.write((q) => q.insert({ name: 'Alice', balance: 100 }))
          await userRepo.write((q) => q.where({ name: 'Alice' }).update({ balance: 200 }))
        })

        const users = await db('users').select('*')
        expect(users).toHaveLength(1)
        expect(users[0]).toMatchObject({ name: 'Alice', balance: 200 })
      })

      it('rolls back on error', async () => {
        await expect(
          Stockpile.transaction(db, async () => {
            await userRepo.write((q) => q.insert({ name: 'Alice', balance: 100 }))
            throw new Error('Transaction failed')
          })
        ).rejects.toThrow('Transaction failed')

        const users = await db('users').select('*')
        expect(users).toHaveLength(0)
      })
    })
  })

  describe('#all', () => {
    it('returns all records', async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])

      const users = await userRepo.all()
      expect(users).toHaveLength(2)
    })

    it('returns an empty array when no records exist', async () => {
      const users = await userRepo.all()
      expect(users).toEqual([])
    })
  })

  describe('#find', () => {
    it('finds a record by primary key', async () => {
      const [user] = await db('users').insert({ name: 'Alice', balance: 100 }).returning('*')

      const expected = await userRepo.find(user.id)
      expect(user).toMatchObject(expected)
    })

    it('throws RecordNotFound when the record does not exist', async () => {
      await expect(userRepo.find(999)).rejects.toThrow(RecordNotFound)
      await expect(userRepo.find(999)).rejects.toThrow("Record not found in 'users' with id=999")
    })
  })

  describe('#findBy', () => {
    beforeEach(async () => {
      await db('users').insert({ name: 'Alice', balance: 100 })
    })

    it('finds a single record matching the conditions', async () => {
      const user = await userRepo.findBy({ name: 'Alice' })
      expect(user).toMatchObject({ name: 'Alice', balance: 100 })
    })

    it('returns undefined when not found', async () => {
      const user = await userRepo.findBy({ name: 'Charlie' })
      expect(user).toBeUndefined()
    })
  })

  describe('#where', () => {
    beforeEach(async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
        { name: 'Charlie', balance: 100 },
      ])
    })

    it('finds all matching records', async () => {
      const users = await userRepo.where({ balance: 100 })
      expect(users).toHaveLength(2)
      expect(users.map((u) => u.name).sort()).toEqual(['Alice', 'Charlie'])
    })

    it('returns an empty array when none match', async () => {
      const users = await userRepo.where({ balance: 999 })
      expect(users).toEqual([])
    })
  })

  describe('#first', () => {
    it('returns the first record by primary key', async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])

      const user = await userRepo.first()
      expect(user).toMatchObject({ id: 1, name: 'Alice' })
    })

    it('returns undefined when no records exist', async () => {
      const user = await userRepo.first()
      expect(user).toBeUndefined()
    })
  })

  describe('#last', () => {
    it('returns the last record by primary key', async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])

      const user = await userRepo.last()
      expect(user).toMatchObject({ id: 2, name: 'Bob' })
    })

    it('returns undefined when no records exist', async () => {
      const user = await userRepo.last()
      expect(user).toBeUndefined()
    })
  })

  describe('#count', () => {
    beforeEach(async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
        { name: 'Charlie', balance: 100 },
      ])
    })

    it('counts all records without conditions', async () => {
      const total = await userRepo.count()
      expect(total).toBe(3)
    })

    it('counts records matching conditions', async () => {
      const total = await userRepo.count({ balance: 100 })
      expect(total).toBe(2)
    })

    it('returns 0 when no records match', async () => {
      const total = await userRepo.count({ balance: 999 })
      expect(total).toBe(0)
    })
  })

  describe('#exists', () => {
    beforeEach(async () => {
      await db('users').insert({ name: 'Alice', balance: 100 })
    })

    it('returns true when a matching record exists', async () => {
      expect(await userRepo.exists({ name: 'Alice' })).toBe(true)
    })

    it('returns false when no matching record exists', async () => {
      expect(await userRepo.exists({ name: 'Charlie' })).toBe(false)
    })
  })

  describe('#pluck', () => {
    beforeEach(async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])
    })

    it('returns an array of values for a single column', async () => {
      const names = await userRepo.pluck('name')
      expect(names).toEqual(['Alice', 'Bob'])
    })
  })

  describe('#create', () => {
    it('creates a new record', async () => {
      await userRepo.create({ name: 'Alice', balance: 100 })

      const users = await db('users').select('*')
      expect(users).toHaveLength(1)
      expect(users[0]).toMatchObject({ name: 'Alice', balance: 100 })
    })
  })

  describe('#updateAll', () => {
    beforeEach(async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])
    })

    it('updates matching records and returns affected row count', async () => {
      const count = await userRepo.updateAll({ name: 'Alice' }, { balance: 200 })
      expect(count).toBe(1)

      const user = await db('users').where({ name: 'Alice' }).first()
      expect(user).toMatchObject({ balance: 200 })
    })
  })

  describe('#destroyBy', () => {
    beforeEach(async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])
    })

    it('deletes matching records and returns deleted count', async () => {
      const count = await userRepo.destroyBy({ name: 'Alice' })
      expect(count).toBe(1)

      const users = await db('users').select('*')
      expect(users).toHaveLength(1)
      expect(users[0]).toMatchObject({ name: 'Bob' })
    })
  })

  describe('#destroyAll', () => {
    it('deletes all records and returns deleted count', async () => {
      await db('users').insert([
        { name: 'Alice', balance: 100 },
        { name: 'Bob', balance: 50 },
      ])

      const count = await userRepo.destroyAll()
      expect(count).toBe(2)

      const users = await db('users').select('*')
      expect(users).toHaveLength(0)
    })
  })

  describe('multi-repository transaction', () => {
    it('executes operations across multiple repositories atomically', async () => {
      await Stockpile.transaction(db, async () => {
        await userRepo.write((q) => q.insert({ id: 1, name: 'Alice', balance: 100 }))
        await accountRepo.write((q) => q.insert({ user_id: 1, balance: 50 }))
        await userRepo.write((q) => q.where({ id: 1 }).update({ balance: 150 }))
      })

      const users = await db('users').select('*')
      const accounts = await db('accounts').select('*')

      expect(users).toHaveLength(1)
      expect(users[0]).toMatchObject({ name: 'Alice', balance: 150 })
      expect(accounts).toHaveLength(1)
      expect(accounts[0]).toMatchObject({ user_id: 1, balance: 50 })
    })

    it('rolls back all repositories on error', async () => {
      await expect(
        Stockpile.transaction(db, async () => {
          await userRepo.write((q) => q.insert({ id: 1, name: 'Alice', balance: 100 }))
          await accountRepo.write((q) => q.insert({ user_id: 1, balance: 50 }))
          throw new Error('Transaction failed')
        })
      ).rejects.toThrow('Transaction failed')

      const users = await db('users').select('*')
      const accounts = await db('accounts').select('*')

      expect(users).toHaveLength(0)
      expect(accounts).toHaveLength(0)
    })
  })
})

describe('When a repository with a global configuration', () => {
  let db: Knex

  class SimpleUserRepository extends Repository {
    constructor() {
      super({ table: 'users' })
    }
  }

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

    Stockpile.configure({ db })
  })

  afterEach(async () => {
    await db.destroy()
    Stockpile.reset()
  })

  it('works without passing db to constructor', async () => {
    const userRepo = new SimpleUserRepository()

    await userRepo.create({ name: 'Alice', balance: 100 })

    const users = await db('users').select('*')
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({ name: 'Alice', balance: 100 })
  })

  it('works with transactions', async () => {
    const userRepo = new SimpleUserRepository()

    await Stockpile.transaction(async () => {
      await userRepo.create({ name: 'Alice', balance: 100 })
      await userRepo.updateAll({ name: 'Alice' }, { balance: 200 })
    })

    const user = await db('users').where({ name: 'Alice' }).first()
    expect(user).toMatchObject({ name: 'Alice', balance: 200 })
  })

  it('rolls back on error', async () => {
    const userRepo = new SimpleUserRepository()

    await expect(
      Stockpile.transaction(async () => {
        await userRepo.create({ name: 'Alice', balance: 100 })
        throw new Error('Rollback!')
      })
    ).rejects.toThrow('Rollback!')

    const users = await db('users').select('*')
    expect(users).toHaveLength(0)
  })
})
