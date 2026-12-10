// The deal share rules: defaults per kind, consistent percentages, the amount split, patches checked as a whole, reasons and dates, and the read-only summary.
// Pure: no server and no database. Synthetic data only.
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, decimalsOf, describeLine, normalizeNew, normalizePatch, osloDate, reasonText, recordedDate, sameFields, splitOf, summarize, unitsOf, type LineView } from "../src/deal-share-rules.ts";

const bad = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: Error & { status?: number }) => e.status === 400 && re.test(e.message), String(re));

test("defaults: listing 60/40, systems 20 of first-year revenue, services 10 percent fee, tail 24 months", () => {
  assert.deepEqual(DEFAULTS.listing, { originator_pct: 60, fee_pct: null, other_pct: 40, tail_months: 24 });
  assert.deepEqual(DEFAULTS.systems, { originator_pct: 20, fee_pct: null, other_pct: 80, tail_months: 24 });
  assert.deepEqual(DEFAULTS.services, { originator_pct: null, fee_pct: 10, other_pct: null, tail_months: 24 });
  for (const kind of ["listing", "systems", "services"] as const) {
    const f = normalizeNew({ kind, label: "Pilot" });
    assert.equal(f.tail_months, 24);
    assert.equal(f.amount_minor, null);
    assert.equal(f.originator_pct, DEFAULTS[kind].originator_pct);
    assert.equal(f.other_pct, DEFAULTS[kind].other_pct);
    assert.equal(f.fee_pct, DEFAULTS[kind].fee_pct);
  }
});

test("listing: originator and other add up to 100; one side given sets the other; a mismatch is refused", () => {
  assert.deepEqual([normalizeNew({ kind: "listing", label: "x", originator_pct: 70 }).other_pct, normalizeNew({ kind: "listing", label: "x", other_pct: 25 }).originator_pct], [30, 75]);
  assert.equal(normalizeNew({ kind: "listing", label: "x", originator_pct: 33.33, other_pct: 66.67 }).other_pct, 66.67);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: 60, other_pct: 50 }), /add up to 100/);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: 101 }), /0 to 100/);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: -1 }), /0 to 100/);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: 10.123 }), /two decimals/);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: "abc" }), /0 to 100/);
  assert.equal(normalizeNew({ kind: "listing", label: "x", originator_pct: "55" }).other_pct, 45, "a form sends digits as text");
  bad(() => normalizeNew({ kind: "listing", label: "x", fee_pct: 10 }), /no franchise fee/);
});

test("systems: the company part always follows the originator part; services take only a fee", () => {
  const s = normalizeNew({ kind: "systems", label: "Platform", originator_pct: 25 });
  assert.deepEqual([s.originator_pct, s.other_pct, s.fee_pct], [25, 75, null]);
  assert.equal(normalizeNew({ kind: "systems", label: "Platform", originator_pct: 0 }).other_pct, 100);
  bad(() => normalizeNew({ kind: "systems", label: "Platform", originator_pct: 25, other_pct: 70 }), /add up to 100/);
  const v = normalizeNew({ kind: "services", label: "Delivery", fee_pct: 12.5 });
  assert.deepEqual([v.fee_pct, v.originator_pct, v.other_pct], [12.5, null, null]);
  bad(() => normalizeNew({ kind: "services", label: "Delivery", originator_pct: 60 }), /franchise fee/);
  bad(() => normalizeNew({ kind: "services", label: "Delivery", fee_pct: 150 }), /0 to 100/);
});

test("kind, label, amount, currency, tail and note are checked", () => {
  bad(() => normalizeNew({ label: "x" }), /kind is/);
  bad(() => normalizeNew({ kind: "bundle", label: "x" }), /kind is/);
  bad(() => normalizeNew({ kind: "listing" }), /label is required/);
  bad(() => normalizeNew({ kind: "listing", label: "   " }), /label is required/);
  bad(() => normalizeNew({ kind: "listing", label: "x".repeat(121) }), /at most 120/);
  bad(() => normalizeNew({ kind: "listing", label: "x", note: "n".repeat(1001) }), /at most 1000/);
  bad(() => normalizeNew(null), /JSON object/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: 1000 }), /needs a currency/);
  bad(() => normalizeNew({ kind: "listing", label: "x", currency: "NOK" }), /needs an amount/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: -5, currency: "NOK" }), /plain decimal/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: 10.005, currency: "NOK" }), /plain decimal/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: 10, currency: "kr" }), /three-letter/);
  bad(() => normalizeNew({ kind: "listing", label: "x", tail_months: 121 }), /0 to 120/);
  bad(() => normalizeNew({ kind: "listing", label: "x", tail_months: 1.5 }), /whole number/);
  const ok = normalizeNew({ kind: "listing", label: "  Pilot  ", amount: "1250.50", currency: "nok", tail_months: "12", note: " n " });
  assert.deepEqual([ok.label, ok.amount_minor, ok.currency, ok.tail_months, ok.note], ["Pilot", 125050, "NOK", 12, "n"]);
  assert.equal(normalizeNew({ kind: "listing", label: "x", tail_months: 0 }).tail_months, 0);
});

test("the split adds up to the amount to the cent, and the sides are named for the kind", () => {
  const listing = normalizeNew({ kind: "listing", label: "x", amount: 1000, currency: "NOK" });
  assert.deepEqual(splitOf(listing), { originator: 60000, other: 40000, currency: "NOK" });
  const odd = normalizeNew({ kind: "listing", label: "x", amount: 0.01, currency: "EUR", originator_pct: 33.33 });
  const so = splitOf(odd)!;
  assert.equal(so.originator + so.other, 1, "an odd cent is not lost");
  const systems = splitOf(normalizeNew({ kind: "systems", label: "x", amount: 500, currency: "NOK" }))!;
  assert.deepEqual([systems.originator, systems.other], [10000, 40000]);
  const services = splitOf(normalizeNew({ kind: "services", label: "x", amount: 500, currency: "NOK" }))!;
  assert.deepEqual([services.originator, services.other], [45000, 5000], "the partner keeps the revenue and pays the fee");
  assert.equal(splitOf(normalizeNew({ kind: "listing", label: "x" })), null, "no amount, no split");
  for (const pct of [0, 100, 12.34, 99.99]) {
    const s = splitOf(normalizeNew({ kind: "listing", label: "x", amount: 9876.54, currency: "NOK", originator_pct: pct }))!;
    assert.equal(s.originator + s.other, 987654);
  }
});

test("a patch changes only what was sent and is checked as a whole; the kind never changes", () => {
  const cur = normalizeNew({ kind: "listing", label: "Pilot", amount: 1000, currency: "NOK" });
  const a = normalizePatch(cur, { originator_pct: 70 });
  assert.deepEqual([a.originator_pct, a.other_pct, a.label, a.amount_minor], [70, 30, "Pilot", 100000]);
  assert.equal(normalizePatch(cur, { other_pct: 10 }).originator_pct, 90);
  bad(() => normalizePatch(cur, { originator_pct: 70, other_pct: 40 }), /add up to 100/);
  bad(() => normalizePatch(cur, { kind: "systems" }), /kind cannot change/);
  assert.equal(normalizePatch(cur, { kind: "listing" }).kind, "listing", "naming the same kind is fine");
  bad(() => normalizePatch(cur, { label: "" }), /label is required/);
  const cleared = normalizePatch(cur, { amount: null });
  assert.deepEqual([cleared.amount_minor, cleared.currency], [null, null]);
  const moved = normalizePatch(cur, { amount: 2000 });
  assert.deepEqual([moved.amount_minor, moved.currency], [200000, "NOK"], "the currency stays");
  assert.equal(sameFields(cur, normalizePatch(cur, {})), true, "an empty patch changes nothing");
  const svc = normalizeNew({ kind: "services", label: "x" });
  bad(() => normalizePatch(svc, { originator_pct: 10 }), /franchise fee/);
  assert.equal(normalizePatch(svc, { fee_pct: 15 }).fee_pct, 15);
  const sys = normalizeNew({ kind: "systems", label: "x" });
  assert.deepEqual([normalizePatch(sys, { originator_pct: 30 }).other_pct, normalizePatch(sys, { tail_months: 36 }).tail_months], [70, 36]);
});

test("a reason is required for a void or a change of originator, and a recorded date is not in the future", () => {
  bad(() => reasonText(undefined), /reason is required/);
  bad(() => reasonText("  "), /reason is required/);
  bad(() => reasonText("ab"), /at least 3/);
  bad(() => reasonText("x".repeat(501)), /at most 500/);
  assert.equal(reasonText("  Agreed with the partner "), "Agreed with the partner");
  const now = new Date("2026-11-26T10:00:00Z");
  assert.equal(recordedDate(undefined, now), null);
  assert.equal(recordedDate("2026-11-01", now), "2026-11-01T00:00:00.000Z");
  bad(() => recordedDate("2027-01-01", now), /future/);
  bad(() => recordedDate("2026-02-30", now), /real date/);
  bad(() => recordedDate("2026-13-01", now), /real date/);
  bad(() => recordedDate("1999-12-31", now), /real date/);
  bad(() => recordedDate("yesterday", now), /real date/);
  bad(() => recordedDate("2026-11-01T10:00:00Z", now), /real date/);
  bad(() => recordedDate(20261101, now), /date/);
});

test("amounts are strict decimals: no blank, hex, exponent, sign, spaces, comma, a third decimal or more than 11 whole digits; a whole-unit currency takes no fraction", () => {
  for (const amount of ["", " ", "0x10", "1e3", "1E3", "-1", "+5", "1 250", "1,5", ".5", "5.", "1.234", "NaN", "Infinity", 1e21, 1e-7, 0.1 + 0.2, true, [], {}]) {
    bad(() => normalizeNew({ kind: "listing", label: "x", amount, currency: "NOK" }), /plain decimal/);
  }
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "99999999999.99", currency: "NOK" }).amount_minor, 9999999999999);
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "0", currency: "NOK" }).amount_minor, 0);
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "10.5", currency: "NOK" }).amount_minor, 1050);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: "123456789012", currency: "NOK" }), /too large/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: "10.50", currency: "JPY" }), /whole number/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: "10.0", currency: "KRW" }), /whole number/);
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "1000", currency: "JPY" }).amount_minor, 1000);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: "0x10" }), /0 to 100/);
  bad(() => normalizeNew({ kind: "listing", label: "x", originator_pct: "1e1" }), /0 to 100/);
});

test("labels, notes and reasons lose control, bidi and zero-width characters and line breaks", () => {
  const f = normalizeNew({ kind: "listing", label: "Pi\u202elot\u200b\u0007 offer\r\nsecond\tline", note: "a\nb\u2066c\u2069" });
  assert.equal(f.label, "Pilot offer second line");
  assert.equal(f.note, "a bc");
  assert.equal(reasonText("Agreed\u202e with\nboth"), "Agreed with both");
  bad(() => normalizeNew({ kind: "listing", label: "\u202e\u200b" }), /label is required/);
});

test("rounding: one rule in integer minor units, the originator's side half up and the other side the rest, so the two always add up (18 cases)", () => {
  // [kind, amount in minor units, percent, expected originator's side]
  const cases: ["listing" | "systems" | "services", number, number, number][] = [
    ["listing", 1, 50, 1], ["listing", 3, 50, 2], ["listing", 5, 10, 1], ["listing", 105, 10, 11], ["listing", 1005, 30, 302], ["listing", 35, 30, 11],
    ["listing", 0, 50, 0], ["listing", 1, 49.99, 0], ["listing", 1, 50.01, 1], ["listing", 2, 25, 1], ["listing", 7, 50, 4], ["listing", 100, 0, 0],
    ["listing", 100, 100, 100], ["listing", 333, 33.33, 111], ["systems", 5, 10, 1], ["systems", 15, 30, 5],
    ["services", 105, 10, 95], ["services", 1005, 15, 854],
  ];
  assert.equal(cases.length, 18);
  for (const [kind, amount_minor, p, want] of cases) {
    const s = splitOf({ kind, amount_minor, currency: "NOK", originator_pct: kind === "services" ? null : p, fee_pct: kind === "services" ? p : null })!;
    assert.equal(s.originator, want, `${kind} ${amount_minor} @ ${p}%`);
    assert.equal(s.originator + s.other, amount_minor, `${kind} ${amount_minor} @ ${p}%: the sides add up`);
    // Independent check in BigInt: half up on the originator's side.
    const hundredths = BigInt(Math.round((kind === "services" ? 100 - p : p) * 100));
    assert.equal(BigInt(s.originator), (BigInt(amount_minor) * hundredths + 5000n) / 10000n);
  }
  // The largest amount stays exact.
  const big = splitOf({ kind: "listing", amount_minor: 9999999999999, currency: "NOK", originator_pct: 33.33, fee_pct: null })!;
  assert.equal(big.originator + big.other, 9999999999999);
  assert.equal(BigInt(big.originator), (9999999999999n * 3333n + 5000n) / 10000n);
});


test("dates are Oslo calendar days: today is allowed at any hour, tomorrow never, and not before the case", () => {
  // 00:30 in Oslo on 2026-11-27 is 23:30 UTC on the 26th: the Oslo day is the 27th, so it is allowed (it was refused before).
  const winter = new Date("2026-11-26T23:30:00Z");
  assert.equal(osloDate(winter), "2026-11-27");
  assert.equal(recordedDate("2026-11-27", winter), "2026-11-27T00:00:00.000Z");
  bad(() => recordedDate("2026-11-28", winter), /future/);
  // The same in summer time (UTC+2): 00:30 on 2026-07-01 is 22:30 UTC on 06-30.
  const summer = new Date("2026-06-30T22:30:00Z");
  assert.equal(osloDate(summer), "2026-07-01");
  assert.equal(recordedDate("2026-07-01", summer), "2026-07-01T00:00:00.000Z");
  bad(() => recordedDate("2026-07-02", summer), /future/);
  // Late evening in Oslo is still the same Oslo day.
  assert.equal(recordedDate("2026-11-26", new Date("2026-11-26T22:30:00Z")), "2026-11-26T00:00:00.000Z");
  // Not before the day the case was made (an instant, compared as Oslo days).
  const now = new Date("2026-11-30T12:00:00Z");
  assert.equal(recordedDate("2026-11-26", now, "2026-11-26T09:00:00Z"), "2026-11-26T00:00:00.000Z");
  assert.equal(recordedDate("2026-11-27", now, "2026-11-26T23:30:00Z"), "2026-11-27T00:00:00.000Z", "a case made at 00:30 Oslo time on the 27th is a 27th case");
  bad(() => recordedDate("2026-11-26", now, "2026-11-26T23:30:00Z"), /before the case was created \(2026-11-27\)/);
  bad(() => recordedDate("2000-01-02", now, "2026-11-26T09:00:00Z"), /before the case was created/);
});

test("currencies keep their own decimals: whole units for JPY and KRW, three decimals for KWD and BHD, two for the rest; one rounding rule for all", () => {
  assert.deepEqual(["JPY", "KRW", "CLP", "ISK", "NOK", "USD", "KWD", "BHD", "OMR", "JOD", "TND"].map(decimalsOf), [0, 0, 0, 0, 2, 2, 3, 3, 3, 3, 3]);
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "1000", currency: "JPY" }).amount_minor, 1000, "a yen is the smallest unit");
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "1.005", currency: "KWD" }).amount_minor, 1005);
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: "2", currency: "KWD" }).amount_minor, 2000);
  assert.equal(normalizeNew({ kind: "listing", label: "x", amount: 0.5, currency: "BHD" }).amount_minor, 500);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: "1.0055", currency: "KWD" }), /at most 3 decimals/);
  bad(() => normalizeNew({ kind: "listing", label: "x", amount: "1.005", currency: "NOK" }), /at most 2 decimals/);
  assert.equal(unitsOf(1005, "KWD"), 1.005);
  assert.equal(unitsOf(1000, "JPY"), 1000);
  // A JPY split is in whole yen: 105 yen at 10% is 11 (half up), 94 for the other side.
  const jpy = splitOf(normalizeNew({ kind: "listing", label: "x", amount: "105", currency: "JPY", originator_pct: 10 }))!;
  assert.deepEqual([jpy.originator, jpy.other], [11, 94]);
  const kwd = splitOf(normalizeNew({ kind: "listing", label: "x", amount: "1.005", currency: "KWD", originator_pct: 50 }))!;
  assert.deepEqual([kwd.originator, kwd.other], [503, 502], "half up on the originator, the rest on the other side");
  assert.match(describeLine(view({ kind: "listing", originator_pct: 50, other_pct: 50, amount_minor: 1005, currency: "KWD" })), /0\.503 KWD to the originator, 0\.502 KWD to the other side/);
});

test("property: for every kind and currency the two sides are whole minor units that add up to the amount, with the originator's side rounded half up", () => {
  let seed = 12345;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const currencies = ["NOK", "JPY", "KRW", "KWD", "BHD", "USD", "CLP"];
  for (let i = 0; i < 4000; i++) {
    const cur = currencies[rnd(currencies.length)];
    const d = decimalsOf(cur);
    const whole = i % 9 === 0 ? String(rnd(99999)) + String(rnd(9999)) : String(rnd(100000));
    const frac = d ? "." + String(rnd(10 ** d)).padStart(d, "0") : "";
    const kind = (["listing", "systems", "services"] as const)[rnd(3)];
    const pct = rnd(10001) / 100;
    const f = normalizeNew({ kind, label: "x", amount: whole + frac, currency: cur, ...(kind === "services" ? { fee_pct: pct } : { originator_pct: pct }) });
    const sp = splitOf(f)!;
    const total = f.amount_minor!;
    assert.ok(Number.isInteger(sp.originator) && Number.isInteger(sp.other) && sp.originator >= 0 && sp.other >= 0, `${kind} ${cur} ${whole}${frac} @ ${pct}`);
    assert.equal(sp.originator + sp.other, total, `${kind} ${cur} ${whole}${frac} @ ${pct}: the sides add up`);
    const hundredths = BigInt(Math.round((kind === "services" ? 100 - pct : pct) * 100));
    assert.equal(BigInt(sp.originator), (BigInt(total) * hundredths + 5000n) / 10000n, `${kind} ${cur} ${whole}${frac} @ ${pct}: half up`);
  }
});

const view = (over: Partial<LineView> & Pick<LineView, "kind">): LineView => ({ id: "dsl_1", label: "Pilot", amount_minor: null, currency: null, originator_pct: null, fee_pct: null, other_pct: null, tail_months: 24, note: "", created_at: "2026-11-26T00:00:00.000Z", updated_at: "2026-11-26T00:00:00.000Z", voided_at: null, void_reason: null, ...over });

test("summary: the originator by name and date, the active lines in words, voided ones counted, no ids of people", () => {
  const lines = [
    view({ id: "dsl_a", kind: "listing", label: "Marketplace offer", originator_pct: 60, other_pct: 40, amount_minor: 100000, currency: "NOK" }),
    view({ id: "dsl_b", kind: "services", label: "Delivery", fee_pct: 10 }),
    view({ id: "dsl_c", kind: "systems", label: "Old", originator_pct: 20, other_pct: 80, voided_at: "2026-11-27T00:00:00.000Z", void_reason: "Replaced" }),
  ];
  const s = summarize({ originator_label: "Ada Partner", recorded_at: "2026-11-20T09:00:00.000Z", status: "confirmed", claimed_by_label: null, claimed_at: null }, lines);
  assert.deepEqual(s.originator, { label: "Ada Partner", recorded_at: "2026-11-20T09:00:00.000Z", status: "confirmed" });
  assert.equal(s.settled, true);
  assert.deepEqual(s.lines.map((l) => l.id), ["dsl_a", "dsl_b"]);
  assert.equal(s.voided, 1);
  assert.match(s.text, /Originated by Ada Partner, recorded 2026-11-20\. Confirmed\./);
  assert.match(s.text, /Listing, Marketplace offer: originator 60% and other side 40%, tail 24 months\. 600 NOK to the originator, 400 NOK to the other side\./);
  assert.match(s.text, /Services, Delivery: partner keeps the revenue and pays the company a 10% franchise fee/);
  assert.doesNotMatch(JSON.stringify(s), /u_secret|u_other|Old/);
  assert.match(summarize(null, []).text, /No originator recorded\. The split cannot be settled until one is recorded\.\nNo share lines yet\./);
  assert.match(describeLine(view({ kind: "systems", originator_pct: 20, other_pct: 80, amount_minor: 50000, currency: "NOK" })), /originator 20% of first-year revenue, company 80%.*100 NOK to the originator, 400 NOK to the company/);
});

test("summary of a claim says it waits for the owner; a rejected claim reads as no originator", () => {
  const claimed = summarize({ originator_label: "Ada Partner", recorded_at: "2026-11-20T00:00:00.000Z", status: "claimed", claimed_by_label: "Bo Partner", claimed_at: "2026-11-21T09:00:00.000Z" }, []);
  assert.equal(claimed.settled, false);
  assert.match(claimed.text, /Originator claimed by Bo Partner on 2026-11-21: Ada Partner, waiting for the owner\. The split cannot be settled until the owner confirms\./);
  const rejected = summarize({ originator_label: "Ada Partner", recorded_at: "2026-11-20T00:00:00.000Z", status: "rejected", claimed_by_label: "Bo Partner", claimed_at: "2026-11-21T09:00:00.000Z" }, []);
  assert.deepEqual([rejected.originator, rejected.settled], [null, false]);
  assert.match(rejected.text, /No originator recorded\./);
});
