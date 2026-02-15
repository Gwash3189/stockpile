import type { Knex } from 'knex'
import { Stockpile } from './stockpile'
import { RecordNotFound } from './errors'

/**
 * Repository configuration options
 */
export interface RepositoryConfig {
  /**
   * Table name for this repository
   */
  table: string
  /**
   * Primary key column name (defaults to 'id')
   */
  primaryKey?: string
  /**
   * Stockpile instance to use for transaction management
   * If not provided, will use the global instance or require explicit db
   */
  stockpile?: Stockpile
  /**
   * Database connection (backwards compatible, can be omitted if stockpile is provided)
   */
  db?: Knex
  /**
   * Optional read replica connection
   */
  readerDb?: Knex
}

/**
 * Base repository class that automatically uses transaction context.
 * Provides a Rails ActiveRecord-inspired query API backed by Knex.
 *
 * @template TRecord - The record type for this table
 * @template TResult - The result type (defaults to TRecord)
 *
 * @example
 * ```ts
 * interface User {
 *   id: number
 *   name: string
 *   balance: number
 * }
 *
 * class UserRepository extends Repository<User> {
 *   constructor() {
 *     super({ table: 'users' })
 *   }
 * }
 *
 * const userRepo = new UserRepository()
 *
 * // Rails-style convenience methods
 * const users = await userRepo.all()
 * const alice = await userRepo.find(1)
 * const bob = await userRepo.findBy({ name: 'Bob' })
 *
 * // Full Knex access via callbacks
 * const rich = await userRepo.query(q =>
 *   q.where('balance', '>', 1000).orderBy('name').limit(10)
 * )
 * ```
 */
export abstract class Repository<TRecord extends {} = any, TResult = TRecord[]> {
  protected tableName: string
  protected primaryKey: string
  protected stockpile?: Stockpile
  protected db?: Knex
  protected readerDb?: Knex

  constructor(options: RepositoryConfig) {
    this.tableName = options.table
    this.primaryKey = options.primaryKey ?? 'id'
    this.stockpile = options.stockpile
    this.db = options.db
    this.readerDb = options.readerDb

    // Validation: must have either stockpile or db
    if (!this.stockpile && !this.db) {
      // Try to use global instance as fallback
      try {
        this.stockpile = Stockpile.getGlobalInstance()
      } catch {
        throw new Error(
          'Repository requires either a Stockpile instance, a db connection, or global Stockpile configuration. ' +
            'Provide { stockpile } or { db } in constructor, or call Stockpile.configure({ db }) first.'
        )
      }
    }
  }

  /**
   * Get the database connection for this repository
   */
  protected getDb(): Knex {
    if (this.stockpile) {
      return this.stockpile.getDb()
    }
    if (this.db) {
      return this.db
    }
    throw new Error('No database connection available')
  }

  /**
   * Get the reader database connection for this repository
   */
  protected getReaderDb(): Knex | undefined {
    if (this.stockpile) {
      return this.stockpile.getReaderDb()
    }
    return this.readerDb
  }

  // ---------------------------------------------------------------------------
  // Escape hatches — full Knex query builder access
  // ---------------------------------------------------------------------------

  /**
   * Execute a read query with full Knex query builder access.
   * - Within a transaction: uses the transaction connection (read-your-writes)
   * - Outside a transaction: uses the reader connection if available
   *
   * The callback receives a Knex QueryBuilder scoped to this table. You can
   * return the builder directly (it's thenable) or use async/await.
   *
   * @example
   * ```ts
   * const users = await userRepo.query(q =>
   *   q.where('balance', '>', 100).orderBy('name').limit(10)
   * )
   * ```
   */
  async query<T>(
    callback: (q: Knex.QueryBuilder<TRecord, TResult>) => T | PromiseLike<T>
  ): Promise<T> {
    if (Stockpile.inTransaction()) {
      const db = this.getDb()
      const connection = Stockpile.getConnection(db)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q = connection<TRecord, TResult>(this.tableName) as any as Knex.QueryBuilder<
        TRecord,
        TResult
      >
      return callback(q)
    }

    const connection = this.getReaderDb() || this.getDb()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = connection<TRecord, TResult>(this.tableName) as any as Knex.QueryBuilder<
      TRecord,
      TResult
    >
    return callback(q)
  }

  /**
   * Execute a write operation with full Knex query builder access.
   * Uses the transaction connection if in a transaction, otherwise the primary connection.
   *
   * @example
   * ```ts
   * await userRepo.write(q =>
   *   q.where('balance', '<', 0).update({ flagged: true })
   * )
   * ```
   */
  async write<T>(
    callback: (q: Knex.QueryBuilder<TRecord, TResult>) => T | PromiseLike<T>
  ): Promise<T> {
    const db = this.getDb()
    const connection = Stockpile.getConnection(db)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = connection<TRecord, TResult>(this.tableName) as any as Knex.QueryBuilder<
      TRecord,
      TResult
    >
    return callback(q)
  }

  // ---------------------------------------------------------------------------
  // Rails-inspired read convenience methods
  // ---------------------------------------------------------------------------

  /**
   * Returns all records in the table.
   * Like `User.all` in Rails.
   */
  async all(): Promise<TRecord[]> {
    return this.query((q) => q.select('*')) as Promise<TRecord[]>
  }

  /**
   * Find a record by primary key. Throws RecordNotFound if not found.
   * Like `User.find(1)` in Rails.
   */
  async find(id: string | number): Promise<TRecord> {
    const record = await this.query((q) => q.where(this.primaryKey, id).first())
    if (!record) {
      throw new RecordNotFound(this.tableName, id)
    }
    return record as TRecord
  }

  /**
   * Find a single record matching the conditions. Returns undefined if not found.
   * Like `User.find_by(name: "Alice")` in Rails.
   */
  async findBy(conditions: Partial<TRecord>): Promise<TRecord | undefined> {
    return this.query((q) => q.where(conditions).first())
  }

  /**
   * Find all records matching the conditions.
   * Like `User.where(active: true)` in Rails.
   */
  async where(conditions: Partial<TRecord>): Promise<TRecord[]> {
    return this.query((q) => q.where(conditions).select('*')) as Promise<TRecord[]>
  }

  /**
   * Returns the first record (ordered by primary key ascending).
   * Like `User.first` in Rails.
   */
  async first(): Promise<TRecord | undefined> {
    return this.query((q) => q.orderBy(this.primaryKey, 'asc').first())
  }

  /**
   * Returns the last record (ordered by primary key descending).
   * Like `User.last` in Rails.
   */
  async last(): Promise<TRecord | undefined> {
    return this.query((q) => q.orderBy(this.primaryKey, 'desc').first())
  }

  /**
   * Count records, optionally filtered by conditions.
   * Like `User.count` or `User.where(active: true).count` in Rails.
   */
  async count(conditions?: Partial<TRecord>): Promise<number> {
    return this.query(async (q) => {
      const builder = conditions ? q.where(conditions) : q
      const result = await builder.count({ count: '*' })
      return Number(result[0]?.count ?? 0)
    })
  }

  /**
   * Check if any records match the conditions.
   * Like `User.exists?(name: "Alice")` in Rails.
   */
  async exists(conditions: Partial<TRecord>): Promise<boolean> {
    const record = await this.query((q) => q.where(conditions).first())
    return record !== undefined
  }

  /**
   * Get an array of values for a single column.
   * Like `User.pluck(:name)` in Rails.
   */
  async pluck<K extends keyof TRecord & string>(column: K): Promise<Array<TRecord[K]>> {
    return this.query((q) => q.pluck(column)) as Promise<Array<TRecord[K]>>
  }

  // ---------------------------------------------------------------------------
  // Rails-inspired write convenience methods
  // ---------------------------------------------------------------------------

  /**
   * Create a new record and return it.
   * Like `User.create(name: "Alice")` in Rails.
   */
  async create(data: Partial<TRecord>): Promise<TRecord> {
    const result = await this.write((q) =>
      // @ts-expect-error - Knex's complex insert types are incompatible with generic TRecord
      q.insert(data).returning('*')
    )
    return (Array.isArray(result) ? result[0] : result) as TRecord
  }

  /**
   * Update all records matching the conditions.
   * Like `User.where(active: false).update_all(active: true)` in Rails.
   *
   * @returns Number of affected rows
   */
  async updateAll(conditions: Partial<TRecord>, data: Partial<TRecord>): Promise<number> {
    return this.write<number>((q) =>
      // @ts-expect-error - Knex's complex update types are incompatible with generic TRecord
      q.where(conditions).update(data)
    )
  }

  /**
   * Delete all records matching the conditions.
   * Like `User.destroy_by(name: "Alice")` in Rails.
   *
   * @returns Number of deleted rows
   */
  async destroyBy(conditions: Partial<TRecord>): Promise<number> {
    return this.write((q) => q.where(conditions).delete())
  }

  /**
   * Delete all records in the table.
   * Like `User.destroy_all` in Rails.
   *
   * @returns Number of deleted rows
   */
  async destroyAll(): Promise<number> {
    return this.write((q) => q.delete())
  }
}
