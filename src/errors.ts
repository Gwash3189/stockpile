/**
 * Custom error class for triggering rollback without re-throwing
 * Similar to ActiveRecord::Rollback in Rails
 */
export class StockpileRollback extends Error {
  constructor(message = 'Transaction rolled back') {
    super(message)
    this.name = 'Rollback'
  }
}

/**
 * Thrown when a record is not found by primary key
 * Similar to ActiveRecord::RecordNotFound in Rails
 */
export class RecordNotFound extends Error {
  constructor(table: string, id: string | number) {
    super(`Record not found in '${table}' with id=${String(id)}`)
    this.name = 'RecordNotFound'
  }
}
