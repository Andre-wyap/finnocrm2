// The price lookup for the WhatsApp auto quote. Ported from andrew.my
// (lib/medical); keep the two in step. Pure functions: `npm test` checks them
// without a database.

// Relative imports so `npm test` (plain Node, no path aliases) can load this file.
import { insuranceAge } from "../age.ts";
import { MAX_QUOTE_AGE, ORIGINAL_PRICE_MARKUP, OPTION_INFO, SMOKER_FROM_AGE, optionForAge, type PlanOption } from "./plans.ts";

export type Gender = "male" | "female";

export type PriceRow = {
  effective_from: string;
  plan_option: string;
  age: number;
  gender: Gender;
  smoker: boolean | null;
  premium_monthly: number | string;
};

/** The live price list: the rows with the newest effective date that has started. */
export function livePriceList<T extends Pick<PriceRow, "effective_from">>(rows: T[], today: string): T[] {
  const live = rows.map((r) => r.effective_from).filter((d) => d <= today).sort().at(-1);
  return live ? rows.filter((r) => r.effective_from === live) : [];
}

export type PriceResult = {
  /** Insurance age (6-month rule, lib/age.ts). */
  age: number | null;
  option: PlanOption | null;
  monthly: number | null;
  /** Why there's no price, or null if there is one. */
  skipped: "no_dob" | "over_70" | "missing_details" | "no_price" | null;
};

export function priceFor(
  rows: PriceRow[],
  person: { dob: string | null; gender: Gender | null; smoker: boolean | null },
  today: string,
): PriceResult {
  if (!person.dob) return { age: null, option: null, monthly: null, skipped: "no_dob" };
  const age = insuranceAge(person.dob, today);
  if (age === null) return { age: null, option: null, monthly: null, skipped: "no_dob" };
  if (age > MAX_QUOTE_AGE) return { age, option: null, monthly: null, skipped: "over_70" };
  const option = optionForAge(age);
  if (!option) return { age, option: null, monthly: null, skipped: "no_price" };

  const smoker = age < SMOKER_FROM_AGE ? false : person.smoker;
  if (!person.gender || smoker === null) return { age, option, monthly: null, skipped: "missing_details" };

  const row = rows.find(
    (r) =>
      r.plan_option === option &&
      r.age === age &&
      r.gender === person.gender &&
      (r.smoker === null || r.smoker === smoker),
  );
  return row
    ? { age, option, monthly: Number(row.premium_monthly), skipped: null }
    : { age, option, monthly: null, skipped: "no_price" };
}

export const originalPrice = (monthly: number) => Math.round(monthly * ORIGINAL_PRICE_MARKUP * 100) / 100;

/** "196", "1,313" or "235.20": whole ringgit without decimals, otherwise two. */
export function formatAmount(value: number): string {
  const whole = Number.isInteger(value);
  return value.toLocaleString("en-MY", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}

/** The figures that change by option, for messages. */
export function optionFigures(option: PlanOption) {
  const info = OPTION_INFO[option];
  return {
    co_insurance: info.coInsurance ? String(info.coInsurance.percent) : "",
    co_insurance_cap: info.coInsurance ? formatAmount(info.coInsurance.cap) : "",
    deductible: info.deductible ? formatAmount(info.deductible) : "",
  };
}
