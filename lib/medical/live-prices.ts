import type { Sql, TransactionSql } from 'postgres'
import type { PriceRow } from './pricing.ts'

/** The live price list: the newest one whose start date has come. Empty if there's none. */
export async function loadLivePrices(sql: Sql | TransactionSql, today: string): Promise<PriceRow[]> {
  return sql<PriceRow[]>`
    SELECT effective_from::text, plan_option, age, gender::text, smoker, premium_monthly::text
    FROM medical_prices
    WHERE effective_from = (
      SELECT max(effective_from) FROM medical_prices WHERE effective_from <= ${today}::text::date
    )
    ORDER BY age
  `
}
