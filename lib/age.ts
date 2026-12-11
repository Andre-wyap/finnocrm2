// Insurance age from a date of birth, at today's date in Malaysia time.
//
// The completed age, plus one once 6 months have passed since the last
// birthday, exact to the day. This is the age insurers rate on. Same rule as
// insuranceAge in the andrew.my project, so the CRM and the WhatsApp quote
// always agree. Dates are compared as calendar dates, so the result never
// shifts with the browser's or server's timezone.

/** Today as YYYY-MM-DD in Asia/Kuala_Lumpur. */
export function todayInMalaysia(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(now)
}

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate()

/** Returns null for a missing, invalid or future date of birth. */
export function insuranceAge(
  dob: string | null | undefined,
  today: string = todayInMalaysia()
): number | null {
  const match = dob?.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return null
  const [by, bm, bd] = match.slice(1).map(Number)
  if (bm < 1 || bm > 12 || bd < 1 || bd > daysInMonth(by, bm)) return null

  const [ty, tm, td] = today.split('-').map(Number)
  const hadBirthday = tm > bm || (tm === bm && td >= bd)
  const lastBirthdayYear = hadBirthday ? ty : ty - 1
  const completed = lastBirthdayYear - by
  if (completed < 0) return null

  // 6 months on from the last birthday, keeping the day inside the month
  // (born 31 Aug: 28 or 29 Feb).
  const markYear = bm > 6 ? lastBirthdayYear + 1 : lastBirthdayYear
  const markMonth = bm > 6 ? bm - 6 : bm + 6
  const markDay = Math.min(bd, daysInMonth(markYear, markMonth))

  const reachedMark = ty * 10000 + tm * 100 + td >= markYear * 10000 + markMonth * 100 + markDay
  return reachedMark ? completed + 1 : completed
}
