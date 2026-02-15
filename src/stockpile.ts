import { AsyncLocalStorage } from 'node:async_hooks'
import type { Knex } from 'knex'
import { StockpileRollback } from './errors'

interface TransactionContext {
  trx: Knex.Transaction
  isNested: boolean
}

/**
 * AsyncLocalStorage instance to maintain transaction context
 * across async operations, similar to thread-local storage in Rails
 */
const transactionStorage = new AsyncLocalStorage<TransactionContext>()

/**
 * Configuration options for Stockpile
 */
export interface StockpileConfig {
  /**
   * Primary database connection
   */
  db: Knex
  /**
   * Optional read replica connection for read operations outside transactions
   */
  readerDb?: Knex
}

/**
 * Transaction options
 */
export interface TransactionOptions {
  /**
   * If true, creates a real sub-transaction (savepoint) instead of
   * joining the parent transaction. Similar to Rails' `requires_new: true`
   */
  requiresNew?: boolean
}

/**
 * Stockpile - Rails-inspired transaction management for Node.js
 *
 * Can be used as a static class with global configuration or as instances for multi-database setups.
 */
export class Stockpile {
  private static globalInstance?: Stockpile

  private db: Knex
  private readerDb?: Knex

  /**
   * Create a new Stockpile instance for managing transactions
   *
   * @example
   * ```ts
   * const stockpile = new Stockpile({ db, readerDb })
   * await stockpile.transaction(async () => {
   *   // Your transactional code
   * })
   * ```
   */
  constructor(config: StockpileConfig) {
    this.db = config.db
    this.readerDb = config.readerDb
  }

  /**
   * Configure the global Stockpile instance for static method usage
   *
   * @example
   * ```ts
   * Stockpile.configure({ db, readerDb })
   *
   * // Now you can use static methods without passing db
   * await Stockpile.transaction(async () => {
   *   // Your transactional code
   * })
   * ```
   */
  static configure(config: StockpileConfig): void {
    Stockpile.globalInstance = new Stockpile(config)
  }

  /**
   * Get the configured global instance
   * @throws {Error} If Stockpile has not been configured
   */
  static getGlobalInstance(): Stockpile {
    if (!Stockpile.globalInstance) {
      throw new Error(
        'Stockpile has not been configured. Call Stockpile.configure({ db }) first, ' +
          'or use an instance: new Stockpile({ db })'
      )
    }
    return Stockpile.globalInstance
  }

  /**
   * Get the database connection for this instance
   */
  getDb(): Knex {
    return this.db
  }

  /**
   * Get the reader database connection for this instance (if configured)
   */
  getReaderDb(): Knex | undefined {
    return this.readerDb
  }

  /**
   * Instance method: Execute a function within a transaction context
   *
   * @example
   * ```ts
   * const stockpile = new Stockpile({ db })
   * await stockpile.transaction(async () => {
   *   await userRepo.create({ name: 'Alice' })
   * })
   * ```
   */
  async transaction<T>(callback: () => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    return this.executeTransaction(this.db, callback, options)
  }

  /**
   * Static method: Execute a function within a transaction using the global instance
   *
   * Supports two signatures:
   * 1. With configured global instance: `Stockpile.transaction(async () => {...})`
   * 2. With explicit db (backwards compatible): `Stockpile.transaction(db, async () => {...})`
   *
   * @example
   * ```ts
   * // Using global configuration
   * Stockpile.configure({ db })
   * await Stockpile.transaction(async () => {
   *   await userRepo.create({ name: 'Alice' })
   * })
   *
   * // Or pass db explicitly (backwards compatible)
   * await Stockpile.transaction(db, async () => {
   *   await userRepo.create({ name: 'Alice' })
   * })
   * ```
   */
  static async transaction<T>(
    dbOrCallback: Knex | (() => Promise<T>),
    callbackOrOptions?: (() => Promise<T>) | TransactionOptions,
    maybeOptions?: TransactionOptions
  ): Promise<T> {
    // Signature 1: transaction(callback, options?) - uses global instance
    // Check if first arg is a plain function (not a Knex instance)
    if (typeof dbOrCallback === 'function' && !callbackOrOptions) {
      const callback = dbOrCallback
      const options = {}
      const instance = Stockpile.getGlobalInstance()
      return instance.transaction(callback, options)
    }

    // Also handle transaction(callback, options)
    if (
      typeof dbOrCallback === 'function' &&
      typeof callbackOrOptions === 'object' &&
      !maybeOptions
    ) {
      const callback = dbOrCallback
      const options = callbackOrOptions
      const instance = Stockpile.getGlobalInstance()
      return instance.transaction(callback, options)
    }

    // Signature 2: transaction(db, callback, options?) - backwards compatible
    const db = dbOrCallback as Knex
    const callback = callbackOrOptions as () => Promise<T>
    const options = maybeOptions || {}
    const instance = new Stockpile({ db })
    return instance.transaction(callback, options)
  }

  /**
   * Core transaction execution logic
   */
  private async executeTransaction<T>(
    db: Knex,
    callback: () => Promise<T>,
    options: TransactionOptions
  ): Promise<T> {
    const existingContext = transactionStorage.getStore()

    // If we're already in a transaction and not requiring a new one,
    // just run the callback in the existing transaction context
    if (existingContext && !options.requiresNew) {
      return callback()
    }

    // If we're in a nested transaction with requiresNew: true,
    // use a savepoint (Knex handles this automatically)
    if (existingContext && options.requiresNew) {
      return existingContext.trx.savepoint(async (savepoint) => {
        const nestedContext: TransactionContext = {
          trx: savepoint,
          isNested: true,
        }
        return transactionStorage.run(nestedContext, async () => {
          try {
            return await callback()
          } catch (error) {
            // Knex automatically rolls back savepoint when error is thrown
            // We just need to handle the Rollback exception specially
            if (error instanceof StockpileRollback) {
              // For nested transactions, we propagate Rollback to let parent handle it
              throw error
            }
            throw error
          }
        })
      })
    }

    // Start a new top-level transaction
    try {
      return await db.transaction(async (trx) => {
        const context: TransactionContext = {
          trx,
          isNested: false,
        }

        return transactionStorage.run(context, async () => {
          const result = await callback()
          // Transaction will auto-commit if we return successfully
          return result
        })
      })
    } catch (error) {
      // Rails behavior: Rollback exception triggers rollback but doesn't re-throw
      if (error instanceof StockpileRollback) {
        // Knex has already rolled back, we just don't re-throw
        // Return undefined to match Rails behavior where ActiveRecord::Rollback is silently caught
        return undefined as T
      }
      // All other errors are re-thrown after Knex has rolled back
      throw error
    }
  }

  /**
   * Instance method: Get the current transaction if active, otherwise returns the base connection
   */
  getConnection(): Knex | Knex.Transaction {
    const context = transactionStorage.getStore()
    return context ? context.trx : this.db
  }

  /**
   * Static method: Get the current transaction if active, otherwise returns the base connection
   *
   * Supports two signatures:
   * 1. No args (uses global instance): `Stockpile.getConnection()`
   * 2. With explicit db (backwards compatible): `Stockpile.getConnection(db)`
   */
  static getConnection(db?: Knex): Knex | Knex.Transaction {
    const context = transactionStorage.getStore()
    if (context) {
      return context.trx
    }

    // If db is provided, return it (backwards compatible)
    if (db) {
      return db
    }

    // Otherwise use global instance
    const instance = Stockpile.getGlobalInstance()
    return instance.db
  }

  /**
   * Checks if we're currently in a transaction
   */
  static inTransaction(): boolean {
    return transactionStorage.getStore() !== undefined
  }

  /**
   * Gets the current transaction context (for advanced use cases)
   */
  static getCurrentTransaction(): Knex.Transaction | undefined {
    return transactionStorage.getStore()?.trx
  }

  /**
   * Reset the global configuration (useful for testing)
   */
  static reset(): void {
    Stockpile.globalInstance = undefined
  }
}
