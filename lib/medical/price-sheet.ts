// Reads the insurer's price sheet, saved as CSV or tab-separated text from Excel
// or Google Sheets (WhatsApp → Auto Quote). Runs in the browser for the preview
// and again on the server before saving. Every figure comes from the file;
// nothing is filled in. Ported from andrew.my (lib/medical/price-sheet.ts).

import { OPTION_INFO, PLAN_OPTIONS, SMOKER_FROM_AGE, optionHasSmokerPrice, type PlanOption } from "./plans.ts";
import type { Gender } from "./pricing.ts";

export type SheetPrice = { plan_option: PlanOption; age: number; gender: Gender; smoker: boolean | null; premium_monthly: number };

export type SheetResult = { prices: SheetPrice[]; errors: string[]; warnings: string[] };

/** Splits CSV or tab-separated text into rows, handling quoted cells ("1,313") and Windows line endings. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  // The heading row tells us which: none of the headings contain a tab or comma.
  const separator = src.split(/[\r\n]/, 1)[0].includes("\t") ? "\t" : ",";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === separator) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

type Column = { plan_option: PlanOption; gender: Gender; smoker: boolean | null };

/**
 * Column headings as they appear in the sheet, e.g. "Male Non-Smoker 15% Co-payment"
 * or "Female 5k deductible". "Co-insurance" is accepted too.
 */
export function readHeading(heading: string): Column | null {
  const h = heading.trim().replace(/\s+/g, " ");
  const co = /^(male|female) (non-smoker|smoker) (5|15)% co-(?:payment|insurance)$/i.exec(h);
  if (co) {
    return {
      plan_option: co[3] === "5" ? "assured_5" : "assured_15",
      gender: co[1].toLowerCase() as Gender,
      smoker: co[2].toLowerCase() === "smoker",
    };
  }
  const ded = /^(male|female) (5|10)k deductible$/i.exec(h);
  if (ded) return { plan_option: ded[2] === "5" ? "insured_5k" : "insured_10k", gender: ded[1].toLowerCase() as Gender, smoker: null };
  return null;
}

const EMPTY = new Set(["", "-", "–", "none", "n/a"]);

export function readPriceSheet(text: string): SheetResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rows = parseCsv(text);
  if (rows.length < 2) return { prices: [], errors: ["The file is empty. Save the price sheet as CSV and try again."], warnings };

  const [head, ...body] = rows;
  if (head[0]?.trim().toLowerCase() !== "age") errors.push('The first column should be headed "Age".');

  const columns = head.map((h, i) => {
    if (i === 0) return null;
    const col = readHeading(h);
    if (!col && !EMPTY.has(h.trim().toLowerCase())) warnings.push(`Column "${h.trim()}" isn't a price we use, so it's left out.`);
    return col;
  });

  const prices: SheetPrice[] = [];
  let previousAge: number | null = null;
  body.forEach((cells, r) => {
    const line = r + 2;
    const raw = cells[0]?.trim() ?? "";
    let age = /^\d+$/.test(raw) ? Number(raw) : null;
    if (age === null) {
      // A typo in the age column (e.g. "zz" between 26 and 28): use the next age, and say so.
      if (previousAge === null) {
        errors.push(`Row ${line}: the age "${raw}" isn't a number.`);
        return;
      }
      age = previousAge + 1;
      warnings.push(`Row ${line}: the age "${raw}" isn't a number, so it's read as ${age}. Please fix it in the sheet.`);
    }
    previousAge = age;
    if (age > 70) return;

    columns.forEach((col, c) => {
      if (!col) return;
      const value = (cells[c] ?? "").trim();
      if (EMPTY.has(value.toLowerCase())) return;
      const amount = Number(value.replace(/^RM\s*/i, "").replace(/,/g, ""));
      if (!Number.isFinite(amount) || amount <= 0) {
        errors.push(`Row ${line}, "${head[c].trim()}": "${value}" isn't a price.`);
        return;
      }
      prices.push({ ...col, age, premium_monthly: Math.round(amount * 100) / 100 });
    });
  });

  const seen = new Set<string>();
  for (const p of prices) {
    const key = `${p.plan_option}|${p.age}|${p.gender}|${p.smoker}`;
    if (seen.has(key)) errors.push(`Age ${p.age} appears more than once.`);
    seen.add(key);
  }

  errors.push(...missingPrices(prices));
  return { prices, errors: [...new Set(errors)], warnings };
}

/** Every price the quote needs: each option's ages, both genders, smokers from age 20. */
function missingPrices(prices: SheetPrice[]): string[] {
  const have = new Set(prices.map((p) => `${p.plan_option}|${p.age}|${p.gender}|${p.smoker}`));
  const missing: string[] = [];
  for (const option of PLAN_OPTIONS) {
    const [from, to] = OPTION_INFO[option].ages;
    for (const gender of ["male", "female"] as const) {
      const variants: (boolean | null)[] = optionHasSmokerPrice(option) ? [false, true] : [null];
      for (const smoker of variants) {
        const ages: number[] = [];
        for (let age = from; age <= to; age++) {
          if (smoker && age < SMOKER_FROM_AGE) continue;
          if (!have.has(`${option}|${age}|${gender}|${smoker}`)) ages.push(age);
        }
        if (ages.length) {
          const who = `${gender === "male" ? "Male" : "Female"}${smoker === null ? "" : smoker ? " smoker" : " non-smoker"}`;
          missing.push(`Missing ${OPTION_INFO[option].label} prices for ${who}, age ${ageRanges(ages)}.`);
        }
      }
    }
  }
  return missing;
}

/** [1, 2, 3, 7] → "1–3, 7". */
function ageRanges(ages: number[]): string {
  const parts: string[] = [];
  let start = ages[0];
  for (let i = 1; i <= ages.length; i++) {
    if (ages[i] !== ages[i - 1] + 1) {
      parts.push(start === ages[i - 1] ? String(start) : `${start}–${ages[i - 1]}`);
      start = ages[i];
    }
  }
  return parts.join(", ");
}
