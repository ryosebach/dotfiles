/**
 * Days as the board counts them, written `yyyy-mm-dd`, so that they compare as text. A day starts at
 * 4:00 and not at midnight: an evening that runs late still belongs to the day it started on, and its
 * list does not start over in the middle of it. Days are those of the clock that asks.
 *
 * This module imports nothing, so that the daemon, the app and the tests share it.
 */

export const DAY_STARTS = 4;

/** A day as this module writes it. Whether the month has that day is up to `parseDay`. */
export const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

const pad = (value: number) => String(value).padStart(2, "0");
const written = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const parts = (day: string) => day.split("-").map(Number) as [number, number, number];

/** The day a moment belongs to. */
export function dayOf(moment: Date): string {
  const shifted = new Date(moment.getTime());
  shifted.setHours(shifted.getHours() - DAY_STARTS);
  return written(shifted);
}

export function addDays(day: string, days: number): string {
  const [year, month, date] = parts(day);
  return written(new Date(year, month - 1, date + days));
}

/** How many days `to` comes after `from`. */
export function daysBetween(from: string, to: string): number {
  const at = (day: string) => {
    const [year, month, date] = parts(day);
    return Date.UTC(year, month - 1, date);
  };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/** 0 for Sunday to 6 for Saturday. */
export function weekdayOf(day: string): number {
  const [year, month, date] = parts(day);
  return new Date(year, month - 1, date).getDay();
}

/** The first Monday after a day. */
export const nextMonday = (day: string) => addDays(day, ((8 - weekdayOf(day)) % 7) || 7);

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** "12/29（火）", with the year in front for a day so far from `today` that it could be taken for another. */
export function dayLabel(day: string, today: string): string {
  const [year, month, date] = parts(day);
  const label = `${month}/${date}（${WEEKDAYS[weekdayOf(day)]}）`;
  return Math.abs(daysBetween(today, day)) < 300 ? label : `${year}/${label}`;
}

/**
 * The day a person wrote: "1/5", "1月5日", "2027/1/5" or "2027-01-05", in half-width or full-width
 * digits. Without a year it is the next such day after `today`. Null for anything else, for a day the
 * month does not have, and for one that is not after `today`.
 */
export function parseDay(text: string, today: string): string | null {
  const plain = text
    .trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[／ー－−]/g, "/");
  const match = /^(?:(\d{4})[/\-年])?(\d{1,2})[/\-月](\d{1,2})日?$/.exec(plain);
  if (!match) return null;
  const [, yearText, monthText, dateText] = match;
  const dayIn = (year: number) => {
    const date = new Date(year, Number(monthText) - 1, Number(dateText));
    return date.getMonth() === Number(monthText) - 1 && date.getDate() === Number(dateText) ? written(date) : null;
  };
  if (yearText) {
    const day = dayIn(Number(yearText));
    return day && day > today ? day : null;
  }
  const year = Number(today.slice(0, 4));
  // February 29 may be some years away.
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const day = dayIn(year + ahead);
    if (day && day > today) return day;
  }
  return null;
}
