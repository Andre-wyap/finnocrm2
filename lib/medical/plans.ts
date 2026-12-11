// Medical card plan rules (claude.md §8c): which option each age gets, and what
// that option means. Ported from andrew.my (lib/medical); keep the two in step.
// The prices themselves only ever come from the medical_prices table (admin's upload).

export const PLAN_OPTIONS = ["assured_5", "assured_15", "insured_5k", "insured_10k"] as const;
export type PlanOption = (typeof PLAN_OPTIONS)[number];
export type Plan = "health_assured" | "health_insured";

type OptionInfo = {
  plan: Plan;
  ages: readonly [number, number];
  /** Co-insurance options: the share of each bill and the yearly cap, in RM. */
  coInsurance?: { percent: number; cap: number };
  /** Deductible options: what you pay first each year, in RM. */
  deductible?: number;
  /** Plain name for the app and the lead history. */
  label: string;
};

export const OPTION_INFO: Record<PlanOption, OptionInfo> = {
  assured_5: { plan: "health_assured", ages: [0, 40], coInsurance: { percent: 5, cap: 1000 }, label: "5% co-insurance" },
  assured_15: { plan: "health_assured", ages: [41, 50], coInsurance: { percent: 15, cap: 2500 }, label: "15% co-insurance" },
  insured_5k: { plan: "health_insured", ages: [51, 60], deductible: 5000, label: "RM5,000 deductible" },
  insured_10k: { plan: "health_insured", ages: [61, 70], deductible: 10000, label: "RM10,000 deductible" },
};

/** The highest age we quote. Older people get a manual follow-up. */
export const MAX_QUOTE_AGE = 70;

/** Children and teens are never priced as smokers. */
export const SMOKER_FROM_AGE = 20;

/** The usual price before the 20% welcome discount: the price + 20%. */
export const ORIGINAL_PRICE_MARKUP = 1.2;

export function optionForAge(age: number): PlanOption | null {
  return PLAN_OPTIONS.find((o) => age >= OPTION_INFO[o].ages[0] && age <= OPTION_INFO[o].ages[1]) ?? null;
}

/** Deductible options have one price for smokers and non-smokers. */
export const optionHasSmokerPrice = (option: PlanOption) => OPTION_INFO[option].plan === "health_assured";
