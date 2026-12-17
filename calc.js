// Pure calculation & parsing helpers for Lunch Tracker (Browser + Node compatible)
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
   */
  function calcEqualSplit({
    total = 0,
    perPerson = 0,
    inputMode = "total",
    participants = [],
    includeMe = false,
    paidBy = "me",
    wholeRupees = false,
  }) {
    const uniqueFriends = Array.from(new Set(participants.filter(Boolean)));
    const headcount = uniqueFriends.length + (includeMe ? 1 : 0);

    if (headcount === 0) {
      return { me: 0, amounts: {}, share: 0, total: 0 };
    }

    let share = 0;
    let computedTotal = 0;
    if (inputMode === "perPerson") {
      const raw = Number(perPerson) || 0;
      share = wholeRupees ? Math.round(raw) : round2(raw);
      computedTotal = round2(share * headcount);
    } else {
      computedTotal = round2(Number(total) || 0);
      const rawShare = computedTotal / headcount;
      share = wholeRupees ? Math.round(rawShare) : round2(rawShare);
      if (wholeRupees) {
        computedTotal = share * headcount;
      }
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
    const cleanRemarks = String(remarks || "").trim().toUpperCase();
    return {
      me: 0,
      amounts: { [friendKey]: -amt },
      remarks: cleanRemarks || `${String(friendLabel || friendKey).toUpperCase()} PAYMENT`,
    };
  }

  /**
   * Parse 1-line natural language quick entry:
   * - Payment: "tirtha paid 2000", "k pay 500"
   * - Split:   "momo 560 all", "taxi 350 all +me by himans", "500 gemini each"
   * - Custom:  "k 55 h 65 b 60 t 65 khaja", "khaja k=55 p=40"
   *
   * @param {string} text
   * @param {Array<{key:string, label:string}>} friends
   */
  function parseQuickEntry(text, friends) {
    const raw = String(text || "").trim();
    if (!raw) return null;

    const friendList = friends || [];
    const resolveFriend = (token) => {
      const t = token.toLowerCase().replace(/[^a-z_]/g, "");
      if (!t) return null;
      if (t === "me" || t === "m") return "me";
      // Exact key or label
      let match = friendList.find(
        (f) => f.key.toLowerCase() === t || f.label.toLowerCase() === t
      );
      if (match) return match.key;
      // Prefix match (e.g. "k", "kau", "h", "him", "b", "bir", "t", "tir", "p", "pri")
      const prefixes = friendList.filter((f) =>
        f.label.toLowerCase().startsWith(t)
      );
      if (prefixes.length === 1) return prefixes[0].key;
      return null;
    };

    const tokens = raw.split(/\s+/);

    // 1) Payment pattern: "<friend> paid|pay|settled <amount> [remarks]"
    if (tokens.length >= 3 && /^(paid|pay|gave|settled)$/i.test(tokens[1])) {
      const fKey = resolveFriend(tokens[0]);
      const amt = Number(tokens[2]);
      if (fKey && fKey !== "me" && Number.isFinite(amt) && amt > 0) {
        return {
          mode: "payment",
          friendKey: fKey,
          amount: amt,
          remarks: tokens.slice(3).join(" ").trim(),
        };
      }
    }

    // 2) Split pattern: contains "all" or "each" or "split"
    const hasSplitKeyword = tokens.some((t) => /^(all|each|split)$/i.test(t));
    if (hasSplitKeyword) {
      let amount = 0;
      let inputMode = "total";
      let includeMe = false;
      let paidBy = "me";
      const remarkParts = [];

      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (/^each$/i.test(tok)) {
          inputMode = "perPerson";
        } else if (/^(all|split)$/i.test(tok)) {
          // keyword consumed
        } else if (/^\+?me$/i.test(tok)) {
          includeMe = true;
        } else if (/^by$/i.test(tok) && i + 1 < tokens.length) {
          const payer = resolveFriend(tokens[i + 1]);
          if (payer) {
            paidBy = payer;
            i++;
          }
        } else if (!amount && /^-?\d+(\.\d+)?$/.test(tok)) {
          amount = Math.abs(Number(tok));
        } else {
          remarkParts.push(tok);
        }
      }

      if (amount > 0) {
        return {
          mode: "split",
          inputMode,
          amount,
          participants: friendList.map((f) => f.key),
          includeMe,
          paidBy,
          remarks: remarkParts.join(" ").trim(),
        };
      }
    }

    // 3) Custom pattern: pairs like "k 55" or "k=55" + remaining words as remarks
    const amounts = {};
    let me = 0;
    const remarkParts = [];
    let matchedCount = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      // Check key=value form
      const eqMatch = tok.match(/^([a-zA-Z_]+)=(-?\d+(?:\.\d+)?)$/);
      if (eqMatch) {
        const who = resolveFriend(eqMatch[1]);
        const val = Number(eqMatch[2]);
        if (who && Number.isFinite(val)) {
          if (who === "me") me += val;
          else amounts[who] = (amounts[who] || 0) + val;
          matchedCount++;
          continue;
        }
      }
      // Check "<friend> <number>" pair
      if (i + 1 < tokens.length && /^-?\d+(?:\.\d+)?$/.test(tokens[i + 1])) {
        const who = resolveFriend(tok);
        const val = Number(tokens[i + 1]);
        if (who && Number.isFinite(val)) {
          if (who === "me") me += val;
          else amounts[who] = (amounts[who] || 0) + val;
          matchedCount++;
          i++;
          continue;
        }
      }
      remarkParts.push(tok);
    }

    if (matchedCount > 0) {
      return {
        mode: "custom",
        me,
        amounts,
        remarks: remarkParts.join(" ").trim(),
      };
    }

    return null;
  }

  function formatRs(value) {
    let n = Number(value) || 0;
    if (Math.abs(n) < 0.005) n = 0;
    const abs = Math.abs(n);
    const hasDecimals = Math.abs(abs - Math.round(abs)) > 0.001;
    const formatted = abs.toLocaleString("en-IN", {
      minimumFractionDigits: hasDecimals ? 2 : 0,
      maximumFractionDigits: 2,
    });
    return (n < 0 ? "-रु " : "रु ") + formatted;
  }

  return { calcEqualSplit, calcPayment, parseQuickEntry, formatRs, round2 };
});
