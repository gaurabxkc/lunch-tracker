import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { calcEqualSplit, calcPayment, formatRs } = require("../calc.js");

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
  assert.equal(res.remarks, "Tirtha payment");
});

test("formatRs formats positive, negative, and decimals", () => {
  assert.equal(formatRs(1011), "रु 1,011");
  assert.equal(formatRs(-280), "-रु 280");
  assert.equal(formatRs(37.5), "रु 37.50");
});
