// Which year's credits a leave draws on, and when that balance is projected.
//
// Run: npm run test:dtr

import assert from "node:assert/strict";
import test from "node:test";
import {
  canProjectYear,
  creditYearFor,
  crossYearLeaveError,
  datesInYear,
  isProjectedYear,
  leaveYearOf,
  leaveYears,
} from "../../src/lib/leave-year.ts";

test("year is read from the date text, not shifted by a timezone", () => {
  assert.equal(leaveYearOf("2027-01-01"), 2027);
  assert.equal(leaveYearOf("2026-12-31"), 2026);
});

test("leaveYears is distinct and ascending", () => {
  assert.deepEqual(leaveYears(["2027-01-04", "2026-12-29", "2027-01-05"]), [2026, 2027]);
  assert.deepEqual(leaveYears([]), []);
});

test("credit year is the first date's year, else today's year", () => {
  assert.equal(creditYearFor(["2027-01-04", "2027-01-02"], "2026-12-09"), 2027);
  assert.equal(creditYearFor([], "2026-12-09"), 2026);
});

test("next year is projected until Jan 1; this year and past years are not", () => {
  assert.equal(isProjectedYear(2027, "2026-12-31"), true);
  assert.equal(isProjectedYear(2027, "2027-01-01"), false);
  assert.equal(isProjectedYear(2026, "2026-12-09"), false);
  assert.equal(isProjectedYear(2025, "2026-12-09"), false);
});

test("only next year can be projected", () => {
  assert.equal(canProjectYear(2027, "2026-12-09"), true);
  assert.equal(canProjectYear(2028, "2026-12-09"), false);
  assert.equal(canProjectYear(2026, "2026-12-09"), false);
});

test("a leave within one year is fine", () => {
  assert.equal(crossYearLeaveError(["2027-01-04", "2027-01-05"]), null);
  assert.equal(crossYearLeaveError(["2026-12-29"]), null);
  assert.equal(crossYearLeaveError([]), null);
});

test("a leave spanning two years asks for a separate application", () => {
  const msg = crossYearLeaveError(["2027-01-04", "2026-12-29", "2026-12-30", "2027-01-05"]);
  assert.ok(msg);
  assert.match(msg, /2 day\(s\) in 2026 \(Dec 29 – Dec 30\)/);
  assert.match(msg, /2 day\(s\) in 2027 \(Jan 4 – Jan 5\)/);
  assert.match(msg, /cannot cross into 2027/);
  assert.match(msg, /File the 2026 dates here/);
  assert.match(msg, /separate leave application for the 2027 dates/);
});

test("a single day per year is labelled without a range", () => {
  const msg = crossYearLeaveError(["2026-12-31", "2027-01-04"]);
  assert.match(msg!, /1 day\(s\) in 2026 \(Dec 31\)/);
  assert.match(msg!, /1 day\(s\) in 2027 \(Jan 4\)/);
});

test("datesInYear keeps one year's dates, sorted", () => {
  assert.deepEqual(
    datesInYear(["2027-01-05", "2026-12-29", "2027-01-04"], 2027),
    ["2027-01-04", "2027-01-05"],
  );
});

test("SLBW may run into the next year as one application", () => {
  const dates = ["2026-12-28", "2026-12-29", "2027-01-04", "2027-01-05"];
  assert.equal(crossYearLeaveError(dates, "SLBW"), null);
  // Charged whole to the start date's year.
  assert.equal(creditYearFor(dates, "2026-12-17"), 2026);
  // Other types still split at the year boundary.
  assert.ok(crossYearLeaveError(dates, "SPL"));
  assert.ok(crossYearLeaveError(dates, null));
});

test("VL and SL filed in the start year may run into the next year", () => {
  const dates = ["2027-01-04", "2026-12-29"];
  for (const code of ["VL", "SL"]) {
    assert.equal(crossYearLeaveError(dates, code, "2026-12-21"), null);
    // Filed after the year turned, or filing date unknown: one per year.
    assert.ok(crossYearLeaveError(dates, code, "2027-01-05"));
    assert.ok(crossYearLeaveError(dates, code));
  }
  assert.equal(creditYearFor(dates, "2026-12-21"), 2026);
});

test("credits that lapse yearly stay split even when filed in the start year", () => {
  for (const code of ["SPL", "WL", "FL"]) {
    assert.ok(crossYearLeaveError(["2026-12-29", "2027-01-04"], code, "2026-12-21"));
  }
});

test("a VL may only reach the very next year", () => {
  assert.ok(crossYearLeaveError(["2026-12-29", "2028-01-04"], "VL", "2026-12-21"));
  assert.ok(crossYearLeaveError(["2026-12-29", "2027-01-04", "2028-01-04"], "VL", "2026-12-21"));
});
