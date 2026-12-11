import assert from "node:assert/strict";
import { test } from "node:test";
import type { PriceRow } from "../medical/pricing.ts";
import { buildQuote, formatDob, leadValues, renderPersonMessage, systemTemplateError, templateForOption, type QuoteInputPerson } from "./quote.ts";

// Made-up figures for the tests only. Real prices come from admin's upload.
const today = "2026-11-14";
const row = (r: Partial<PriceRow>): PriceRow => ({
  effective_from: "2026-01-01", plan_option: "assured_5", age: 36, gender: "female", smoker: false, premium_monthly: 196, ...r,
});
const prices: PriceRow[] = [
  row({}), // Tan Mei Ling
  row({ plan_option: "insured_5k", age: 52, gender: "male", smoker: null, premium_monthly: 336 }), // Lim Ah Kow
  row({ age: 9, premium_monthly: 158 }), // Lim Xin
  row({ age: 7, gender: "male", premium_monthly: 162 }), // Lim Jun
];

const family: QuoteInputPerson[] = [
  { name: "Tan Mei Ling", relationship: null, dob: "1991-03-02", gender: "female", smoker: false },
  { name: "Lim Ah Kow", relationship: "spouse", dob: "1975-05-05", gender: "male", smoker: true },
  { name: "Lim Xin", relationship: "child", dob: "2018-01-01", gender: "female", smoker: false },
  { name: "Lim Jun", relationship: "child", dob: "2020-01-01", gender: "male", smoker: false },
  { name: "Tan Hock", relationship: "parent", dob: "1950-01-01", gender: "male", smoker: false },
];

test("family quote: labels, insurance ages, options, templates and remarks", () => {
  const q = buildQuote(family, prices, today);
  assert.deepEqual(q.people.map((p) => p.label), ["You", "Spouse", "Child 1", "Child 2", "Parent"]);
  assert.deepEqual(q.quotable.map((p) => [p.name, p.price.age, p.price.option, p.price.monthly]), [
    ["Tan Mei Ling", 36, "assured_5", 196],
    ["Lim Ah Kow", 52, "insured_5k", 336],
    ["Lim Xin", 9, "assured_5", 158],
    ["Lim Jun", 7, "assured_5", 162],
  ]);
  assert.deepEqual(q.quotable.map((p) => templateForOption(p.price.option)), ["medical_health_assured", "medical_health_insured", "medical_health_assured", "medical_health_assured"]);
  assert.deepEqual(q.remarks, ["Over 70, no auto quote, follow up manually: Parent, Tan Hock"]);
});

test("no price: remark, and nobody quotable when there's no price list", () => {
  const q = buildQuote([{ name: "Wong", relationship: null, dob: "1960-01-01", gender: "male", smoker: false }], prices, today);
  assert.equal(q.quotable.length, 0);
  assert.deepEqual(q.remarks, ["No price found, send quote manually: Wong"]);
  assert.equal(buildQuote(family, [], today).quotable.length, 0);
});

test("birthday is shown as a plain date", () => {
  assert.equal(formatDob("1991-03-02"), "2 Mar 1991");
  assert.equal(formatDob("2020-12-31"), "31 Dec 2020");
});

test("person message: name, birthday, age and the option's figures; sender name kept for send time", () => {
  const q = buildQuote(family, prices, today);
  const template =
    "*Quote for {{person_name}}*\nBorn {{person_dob}} · Age {{age}}\n🤝 Co-insurance: {{co_insurance}}% or RM {{co_insurance_cap}} cap per year\n💳 Premium: RM {{price}} / month (usual RM {{original_price}})\n{{sender_name}}";
  assert.equal(
    renderPersonMessage(template, q.quotable[0], { sender_name: "{{sender_name}}" }),
    "*Quote for Tan Mei Ling*\nBorn 2 Mar 1991 · Age 36\n🤝 Co-insurance: 5% or RM 1,000 cap per year\n💳 Premium: RM 196 / month (usual RM 235.20)\n{{sender_name}}",
  );
  assert.equal(
    renderPersonMessage("Born {{person_dob}} · Age {{age}}\nRM {{price}} / month\n💰 Deductible: RM {{deductible}} per year", q.quotable[1], {}),
    "Born 5 May 1975 · Age 52\nRM 336 / month\n💰 Deductible: RM 5,000 per year",
  );
});

test("missing details and dates that make no sense are never quoted", () => {
  const one = (p: Partial<QuoteInputPerson>) =>
    buildQuote([{ name: "Wong", relationship: null, dob: "1991-03-02", gender: "female", smoker: false, ...p }], prices, today);
  assert.deepEqual(one({ gender: null }).remarks, ["Gender or smoking status is missing, send quote manually: Wong"]);
  assert.deepEqual(one({ smoker: null }).remarks, ["Gender or smoking status is missing, send quote manually: Wong"]);
  for (const dob of [null, "2027-01-01", "1991-02-31"]) {
    assert.deepEqual(one({ dob }).remarks, ["Date of birth is missing or not valid, send quote manually: Wong"]);
  }
});

test("sender_name and agent_name both give the sender", () => {
  const values = leadValues({ full_name: "Tan Mei Ling", state: null }, "Andrew");
  assert.deepEqual([values.sender_name, values.agent_name, values.first_name], ["Andrew", "Andrew", "Tan"]);
});

test("edited templates: typos and missing figures are refused", () => {
  assert.equal(systemTemplateError("medical_health_assured", "RM {{price}} {{co_insurance}}% {{person_name}}"), null);
  assert.match(systemTemplateError("medical_health_assured", "RM {{pice}} {{co_insurance}}")!, /can't use {{pice}}/);
  assert.match(systemTemplateError("medical_health_assured", "RM {{price} {{co_insurance}}")!, /not written correctly/);
  assert.match(systemTemplateError("medical_health_insured", "Hello {{price}}")!, /must include {{deductible}}/);
  assert.match(systemTemplateError("quote_thank_you", "RM {{price}}")!, /can't use/);
  assert.equal(systemTemplateError("quote_thank_you", "Hi {{first_name}}"), null);
});
