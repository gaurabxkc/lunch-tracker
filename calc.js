// Pure calculation helpers for Lunch Tracker (Browser + Node compatible)
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LunchCalc = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  /**
   * Calculate per-person log amounts for an equal split.
   * Matches the central-ledger convention used in Lunch Tracker Data:
   * - Positive = friend owes you (added to their balance)
   * - Negative = you owe friend / friend paid for group / friend settled up
   *
   * @param {Object} opts
   * @param {number} [opts.total]       Total bill amount (used when inputMode === 'total')
   * @param {number} [opts.perPerson]   Per-person amount (used when inputMode === 'perPerson')
   * @param {'total'|'perPerson'} [opts.inputMode='total']
   * @param {string[]} opts.participants Array of friend keys included in the split
   * @param {boolean} [opts.includeMe=false] Whether you are also part of the split
   * @param {string} [opts.paidBy='me']  'me' or a friend key
   * @returns {{ me: number, amounts: Record<string, number>, share: number, total: number }}
   */
  function calcEqualSplit({
    total = 0,
    perPerson = 0,
    inputMode = "total",
    participants = [],
    includeMe = false,
    paidBy = "me",
  }) {
    const uniqueFriends = Array.from(new Set(participants.filter(Boolean)));
    const headcount = uniqueFriends.length + (includeMe ? 1 : 0);

    if (headcount === 0) {
      return { me: 0, amounts: {}, share: 0, total: 0 };
    }

    let share = 0;
    let computedTotal = 0;
    if (inputMode === "perPerson") {
      share = round2(Number(perPerson) || 0);
      computedTotal = round2(share * headcount);
    } else {
      computedTotal = round2(Number(total) || 0);
      share = round2(computedTotal / headcount);
    }

    if (share <= 0) {
      return { me: 0, amounts: {}, share: 0, total: 0 };
    }

    const amounts = {};
    const me = includeMe ? share : 0;

    if (!paidBy || paidBy === "me") {
      for (const key of uniqueFriends) {
        amounts[key] = share;
      }
    } else {
      const payerIncluded = uniqueFriends.includes(paidBy);
      for (const key of uniqueFriends) {
        if (key !== paidBy) {
          amounts[key] = share;
        }
      }
      // Payer covered the full computedTotal; if they were part of the split,
      // subtract their own share so their net credit is -(total - share).
      const netCredit = payerIncluded
        ? round2(computedTotal - share)
        : computedTotal;
      if (netCredit !== 0) {
        amounts[paidBy] = -netCredit;
      }
    }

    return { me, amounts, share, total: computedTotal };
  }

  /**
   * Build a settlement/payment entry (negative amount reduces friend's balance).
   */
  function calcPayment({ friendKey, friendLabel, amount, remarks = "" }) {
    const amt = round2(Math.abs(Number(amount) || 0));
    if (!friendKey || amt <= 0) {
      return { me: 0, amounts: {}, remarks: "" };
    }
    const cleanRemarks = String(remarks || "").trim();
    return {
      me: 0,
      amounts: { [friendKey]: -amt },
      remarks: cleanRemarks || `${friendLabel || friendKey} payment`,
    };
  }

  function formatRs(value) {
    const n = Number(value) || 0;
    const abs = Math.abs(n);
    const hasDecimals = Math.abs(abs - Math.round(abs)) > 0.001;
    const formatted = abs.toLocaleString("en-IN", {
      minimumFractionDigits: hasDecimals ? 2 : 0,
      maximumFractionDigits: 2,
    });
    return (n < 0 ? "-रु " : "रु ") + formatted;
  }

  return { calcEqualSplit, calcPayment, formatRs, round2 };
});
