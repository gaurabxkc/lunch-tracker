import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { calcEqualSplit, calcPayment, parseQuickEntry, formatRs } = require("../calc.js");

const FRIENDS = [
  { key: "kau_shal", label: "Kaushal" },
  { key: "himans", label: "Himans" },
  { key: "b_raj", label: "Biraj" },
  { key: "tirtha", label: "Tirtha" },
  { key: "prince", label: "Prince" },
];

test("equal split paid by me (excluding me)", () => {
  const res = calcEqualSplit({
    total: 560,
    inputMode: "total",
    participants: ["kau_shal", "himans", "b_raj", "tirtha"],
    includeMe: false,
    paidBy: "me",
  });
  assert.equal(res.share, 140);
  assert.equal(res.me, 0);
  assert.deepEqual(res.amounts, {
    kau_shal: 140,
    himans: 140,
    b_raj: 140,
    tirtha: 140,
  });
});

test("whole-rupee split rounds cleanly", () => {
  const res = calcEqualSplit({
    total: 100,
    inputMode: "total",
    participants: ["kau_shal", "himans", "b_raj"],
    includeMe: false,
    paidBy: "me",
    wholeRupees: true,
  });
  assert.equal(res.share, 33);
  assert.deepEqual(res.amounts, { kau_shal: 33, himans: 33, b_raj: 33 });
});

test("per-person mode including Prince and Me", () => {
  const res = calcEqualSplit({
    perPerson: 500,
    inputMode: "perPerson",
    participants: ["kau_shal", "himans", "b_raj", "tirtha", "prince"],
    includeMe: true,
    paidBy: "me",
  });
  assert.equal(res.share, 500);
  assert.equal(res.total, 3000);
  assert.equal(res.me, 500);
  assert.deepEqual(res.amounts, {
    kau_shal: 500,
    himans: 500,
    b_raj: 500,
    tirtha: 500,
    prince: 500,
  });
});

test("friend paid for group (Taxi 350 split 5 ways incl. Me, paid by Himans)", () => {
  const res = calcEqualSplit({
    total: 350,
    inputMode: "total",
    participants: ["kau_shal", "himans", "b_raj", "tirtha"],
    includeMe: true,
    paidBy: "himans",
  });
  assert.equal(res.share, 70);
  assert.equal(res.me, 70);
  assert.deepEqual(res.amounts, {
    kau_shal: 70,
    himans: -280,
    b_raj: 70,
    tirtha: 70,
  });
});

test("friend paid for another friend only (Himans paid 35 for Biraj)", () => {
  const res = calcEqualSplit({
    total: 35,
    inputMode: "total",
    participants: ["b_raj"],
    includeMe: false,
    paidBy: "himans",
  });
  assert.equal(res.share, 35);
  assert.equal(res.me, 0);
  assert.deepEqual(res.amounts, {
    b_raj: 35,
    himans: -35,
  });
});

test("payment / settlement entry", () => {
  const res = calcPayment({
    friendKey: "tirtha",
    friendLabel: "Tirtha",
    amount: 2000,
    remarks: "",
  });
  assert.equal(res.me, 0);
  assert.deepEqual(res.amounts, { tirtha: -2000 });
  assert.equal(res.remarks, "TIRTHA PAYMENT");
});

test("parseQuickEntry parses custom multi-person entry", () => {
  const res = parseQuickEntry("k 55 h 65 b 60 t 65 p 40 khaja", FRIENDS);
  assert.equal(res.mode, "custom");
  assert.deepEqual(res.amounts, {
    kau_shal: 55,
    himans: 65,
    b_raj: 60,
    tirtha: 65,
    prince: 40,
  });
  assert.equal(res.remarks, "khaja");
});

test("parseQuickEntry parses split with payer and +me", () => {
  const res = parseQuickEntry("taxi 350 all +me by himans", FRIENDS);
  assert.equal(res.mode, "split");
  assert.equal(res.amount, 350);
  assert.equal(res.includeMe, true);
  assert.equal(res.paidBy, "himans");
  assert.equal(res.remarks, "taxi");
});

test("parseQuickEntry parses payment entry", () => {
  const res = parseQuickEntry("tirtha paid 2000", FRIENDS);
  assert.equal(res.mode, "payment");
  assert.equal(res.friendKey, "tirtha");
  assert.equal(res.amount, 2000);
});

test("formatRs formats positive, negative, and decimals", () => {
  assert.equal(formatRs(1011), "रु 1,011");
  assert.equal(formatRs(-280), "-रु 280");
  assert.equal(formatRs(37.5), "रु 37.50");
});
