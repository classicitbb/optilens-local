"use strict";

const categories = ["lenses", "misc", "frames"];
const inventory = "Inventory (asset)";
const cost = "Change in inventory (cost of sales)";
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function cents(value, label, optional = false) {
  if (optional && value === "") return 0;
  if (typeof value !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(value)) {
    throw fail(label + " must be a non-negative BBD amount with at most two decimals.");
  }
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function calculate(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail("Enter both monthly valuations.");
  const month = body.month;
  if (typeof month !== "string" || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) {
    throw fail("Choose a valid reporting month.");
  }
  const values = (source, name) => Object.fromEntries(categories.map(key =>
    [key, cents(source?.[key], name + " " + key, key === "frames")]));
  return derive(month, values(body.previous, "Previous"), values(body.current, "Current"));
}

function derive(month, previous, current) {
  const total = values => categories.reduce((sum, key) => sum + values[key], 0);
  const opening = total(previous), closing = total(current);
  const change = closing - opening;
  const journal = change === 0 ? [] : [
    { account: inventory, debit: Math.max(0, change), credit: Math.max(0, -change) },
    { account: cost, debit: Math.max(0, -change), credit: Math.max(0, change) }
  ];
  return { month, previous, current, opening, closing, change, journal };
}

function stats(rows) {
  const latestByMonth = new Map();
  // The store returns newest revisions first.
  for (const row of rows) if (!latestByMonth.has(row.month)) latestByMonth.set(row.month, row);
  const months = [...latestByMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
  const recent = months.slice(0, 12);
  return { months, recentCount: recent.length, increases: recent.filter(r => r.change > 0).length,
    decreases: recent.filter(r => r.change < 0).length, unchanged: recent.filter(r => r.change === 0).length };
}

module.exports = { calculate, derive, stats, fail };
