import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, addDays, dayLabel, dayOf, daysBetween, nextMonday, parseDay } from "../shared/day.ts";

test("a day starts at four in the morning, so a late evening still belongs to it", () => {
  assert.equal(dayOf(new Date(2026, 11, 28, 4, 0)), "2026-12-28");
  assert.equal(dayOf(new Date(2026, 11, 28, 23, 59)), "2026-12-28");
  assert.equal(dayOf(new Date(2026, 11, 29, 3, 59)), "2026-12-28");
  assert.equal(dayOf(new Date(2027, 0, 1, 0, 30)), "2026-12-31");
  assert.match(dayOf(new Date()), DAY);
});

test("days are counted over the ends of months and years", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
  assert.equal(daysBetween("2026-12-28", "2027-01-04"), 7);
  assert.equal(daysBetween("2026-12-28", "2026-12-27"), -1);
});

test("the next Monday comes after the day, also when that is a Monday", () => {
  assert.equal(nextMonday("2026-12-28"), "2027-01-04");
  assert.equal(nextMonday("2026-12-27"), "2026-12-28");
  assert.equal(nextMonday("2026-12-29"), "2027-01-04");
});

test("a day is written with its weekday, and with the year when it is far off", () => {
  assert.equal(dayLabel("2026-12-29", "2026-12-28"), "12/29（火）");
  assert.equal(dayLabel("2027-01-04", "2026-12-28"), "1/4（月）");
  assert.equal(dayLabel("2027-12-27", "2026-12-28"), "2027/12/27（月）");
});

test("a day a person writes is the next such day", () => {
  const today = "2026-12-28";
  for (const [text, day] of [
    ["12/29", "2026-12-29"],
    ["1/5", "2027-01-05"],
    [" １／５ ", "2027-01-05"],
    ["1月5日", "2027-01-05"],
    ["1-5", "2027-01-05"],
    ["2027/2/3", "2027-02-03"],
    ["2027-02-03", "2027-02-03"],
    ["2027年2月3日", "2027-02-03"],
    ["12/28", "2027-12-28"],
    ["2/29", "2028-02-29"],
  ]) {
    assert.equal(parseDay(text, today), day, text);
  }
  for (const text of ["", "あした", "13/1", "2/30", "2026/12/28", "2026/12/1", "2027/2/30", "1/5/6", "105"]) {
    assert.equal(parseDay(text, today), null, text);
  }
});
