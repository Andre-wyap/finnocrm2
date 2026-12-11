import assert from "node:assert/strict";
import { test } from "node:test";
import { optionForAge } from "./plans.ts";
import { parseCsv, readHeading, readPriceSheet } from "./price-sheet.ts";
import { formatAmount, livePriceList, optionFigures, originalPrice, priceFor, type PriceRow } from "./pricing.ts";

// Made-up figures for the tests only. Real prices come from admin's upload.
const today = "2026-11-15";
const row = (r: Partial<PriceRow>): PriceRow => ({
  effective_from: "2026-01-01", plan_option: "assured_5", age: 30, gender: "male", smoker: false, premium_monthly: 100, ...r,
});

test("option by age: 0–40, 41–50, 51–60, 61–70", () => {
  assert.equal(optionForAge(0), "assured_5");
  assert.equal(optionForAge(40), "assured_5");
  assert.equal(optionForAge(41), "assured_15");
  assert.equal(optionForAge(50), "assured_15");
  assert.equal(optionForAge(51), "insured_5k");
  assert.equal(optionForAge(60), "insured_5k");
  assert.equal(optionForAge(61), "insured_10k");
  assert.equal(optionForAge(70), "insured_10k");
  assert.equal(optionForAge(71), null);
});

test("live price list: newest list that has started", () => {
  const rows = [row({ effective_from: "2026-01-01" }), row({ effective_from: "2026-06-01" }), row({ effective_from: "2027-01-01" })];
  assert.deepEqual(livePriceList(rows, today).map((r) => r.effective_from), ["2026-06-01"]);
  assert.deepEqual(livePriceList(rows, "2025-12-31"), []);
});

test("price: uses the insurance age, gender and smoker", () => {
  const rows = [
    row({ age: 30, smoker: false, premium_monthly: 100 }),
    row({ age: 30, smoker: true, premium_monthly: 120 }),
    row({ age: 31, smoker: false, premium_monthly: 130 }),
    row({ age: 30, gender: "female", premium_monthly: 90 }),
  ];
  // Born 1 May 1996: 30, and 6 months past the birthday, so priced at 31.
  assert.deepEqual(priceFor(rows, { dob: "1996-05-01", gender: "male", smoker: false }, today), {
    age: 31, option: "assured_5", monthly: 130, skipped: null,
  });
  assert.equal(priceFor(rows, { dob: "1996-06-01", gender: "male", smoker: true }, today).monthly, 120);
  assert.equal(priceFor(rows, { dob: "1996-06-01", gender: "female", smoker: false }, today).monthly, 90);
});

test("price: under 20 is always priced as a non-smoker", () => {
  const rows = [row({ age: 10, smoker: false, premium_monthly: 80 })];
  assert.equal(priceFor(rows, { dob: "2016-11-01", gender: "male", smoker: true }, today).monthly, 80);
  assert.equal(priceFor(rows, { dob: "2016-11-01", gender: "male", smoker: null }, today).monthly, 80);
});

test("price: deductible rows match smokers and non-smokers", () => {
  const rows = [row({ plan_option: "insured_5k", age: 55, smoker: null, premium_monthly: 300 })];
  assert.equal(priceFor(rows, { dob: "1971-11-01", gender: "male", smoker: true }, today).monthly, 300);
});

test("price: skipped reasons", () => {
  assert.equal(priceFor([], { dob: null, gender: "male", smoker: false }, today).skipped, "no_dob");
  assert.equal(priceFor([], { dob: "1950-01-01", gender: "male", smoker: false }, today).skipped, "over_70");
  assert.equal(priceFor([], { dob: "1990-01-01", gender: null, smoker: false }, today).skipped, "missing_details");
  assert.equal(priceFor([], { dob: "1990-01-01", gender: "male", smoker: null }, today).skipped, "missing_details");
  assert.equal(priceFor([], { dob: "1990-01-01", gender: "male", smoker: false }, today).skipped, "no_price");
});

test("amounts and option figures", () => {
  assert.equal(formatAmount(196), "196");
  assert.equal(formatAmount(1313), "1,313");
  assert.equal(formatAmount(235.2), "235.20");
  assert.equal(originalPrice(196), 235.2);
  assert.deepEqual(optionFigures("assured_5"), { co_insurance: "5", co_insurance_cap: "1,000", deductible: "" });
  assert.deepEqual(optionFigures("assured_15"), { co_insurance: "15", co_insurance_cap: "2,500", deductible: "" });
  assert.deepEqual(optionFigures("insured_10k"), { co_insurance: "", co_insurance_cap: "", deductible: "10,000" });
});

test("csv: quotes, commas and Windows line endings", () => {
  assert.deepEqual(parseCsv('﻿Age,Price\r\n1,"1,313"\r\n\r\n2,"say ""hi"""'), [["Age", "Price"], ["1", "1,313"], ["2", 'say "hi"']]);
});

test("sheet headings", () => {
  assert.deepEqual(readHeading("Male Non-Smoker 15% Co-payment"), { plan_option: "assured_15", gender: "male", smoker: false });
  assert.deepEqual(readHeading("Female Smoker 5% Co-insurance"), { plan_option: "assured_5", gender: "female", smoker: true });
  assert.deepEqual(readHeading("Female 10k deductible"), { plan_option: "insured_10k", gender: "female", smoker: null });
  assert.equal(readHeading("Notes"), null);
});

/** A complete sheet with made-up prices, so the "missing" check passes. */
function fullSheet(edit?: (age: number, cells: string[]) => void): string {
  const heads = ["Male Non-Smoker 15% Co-payment", "Male Smoker 15% Co-payment", "Male Non-Smoker 5% Co-payment", "Male Smoker 5% Co-payment",
    "Male 5k deductible", "Male 10k deductible", "", "Female Non-Smoker 15% Co-payment", "Female Smoker 15% Co-payment",
    "Female Non-Smoker 5% Co-payment", "Female Smoker 5% Co-payment", "Female 5k deductible", "Female 10k deductible"];
  const lines = [["Age", ...heads].join(",")];
  for (let age = 0; age <= 70; age++) {
    const cells = heads.map((h) => (h === "" || (h.includes(" Smoker") && age < 20) ? "-" : String(100 + age)));
    edit?.(age, cells);
    lines.push([String(age), ...cells].join(","));
  }
  return lines.join("\n");
}

test("sheet: a complete sheet reads with no errors", () => {
  const r = readPriceSheet(fullSheet());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.prices.length, 71 * 12 - 20 * 4);
});

test("sheet: a typo in the age column is read as the next age, with a warning", () => {
  const r = readPriceSheet(fullSheet().replace("\n27,", "\nzz,"));
  assert.deepEqual(r.errors, []);
  assert.match(r.warnings[0], /Row 29: the age "zz" .* read as 27/);
  assert.ok(r.prices.some((p) => p.age === 27));
});

test("sheet: missing and bad prices are errors", () => {
  const r = readPriceSheet(fullSheet((age, cells) => {
    if (age >= 55 && age <= 57) cells[4] = "-"; // Male 5k deductible
    if (age === 45) cells[0] = "abc";
  }));
  assert.ok(r.errors.includes("Missing RM5,000 deductible prices for Male, age 55–57."));
  assert.ok(r.errors.some((e) => e.includes('Row 47, "Male Non-Smoker 15% Co-payment": "abc" isn\'t a price.')));
  assert.deepEqual(readPriceSheet("").errors, ["The file is empty. Save the price sheet as CSV and try again."]);
});

test("sheet: tab-separated files read the same as CSV", () => {
  const r = readPriceSheet(fullSheet().replaceAll(",", "\t"));
  assert.deepEqual(r.errors, []);
  assert.equal(r.prices.length, 71 * 12 - 20 * 4);
  assert.deepEqual(parseCsv("Age\tPrice\n1\t1,313"), [["Age", "Price"], ["1", "1,313"]]);
});
