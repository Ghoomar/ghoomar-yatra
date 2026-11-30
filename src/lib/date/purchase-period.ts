import { parseDisplayToISO, validateAndBuildISO } from './date-picker-utils';

type Period = [string, string];
const dates = (locale: string, option: 'month' | 'weekday') => Array.from({ length: option === 'month' ? 12 : 7 }, (_, i) =>
  new Intl.DateTimeFormat(locale, { [option]: 'long', timeZone: 'UTC' }).format(option === 'month' ? Date.UTC(2025,i,1) : Date.UTC(2025,5,1+i)).toLowerCase());
const months = ['en','hi'].map(lang => dates(lang,'month'));
const weekdays = ['en','hi'].map(lang => dates(lang,'weekday'));

export function purchasePeriod(input: string, today: string): Period | null {
  const q = input.trim().toLowerCase();
  const base = new Date(today+'T00:00:00Z');
  const year = base.getUTCFullYear(), month = base.getUTCMonth();
  const iso = (date: Date) => date.toISOString().slice(0,10);
  const offset = (days: number) => iso(new Date(base.getTime() + days * 86400000));
  if (/^(today|आज)$/.test(q)) return [today,today];
  if (/^(yesterday|कल|बीता कल)$/.test(q)) return [offset(-1),offset(-1)];
  const days = /^(?:last (\d+) days|पिछले (\d+) दिन)$/.exec(q);
  if (days && Number(days[1] || days[2]) > 0 && Number(days[1] || days[2]) <= 3660) return [offset(1-Number(days[1] || days[2])),today];
  if (/^(this month|इस महीने|इस माह)$/.test(q)) return [today.slice(0,7)+'-01',today];
  if (/^(last month|पिछले महीने|पिछला महीना)$/.test(q)) return [iso(new Date(Date.UTC(year,month-1,1))),iso(new Date(Date.UTC(year,month,0)))];
  const weekday = /^(?:last|पिछले|पिछला) (.+)$/.exec(q);
  if (weekday) {
    const day = Math.max(...weekdays.map(names => names.indexOf(weekday[1])));
    if (day >= 0) { const d = offset(-((base.getUTCDay()-day+7)%7 || 7)); return [d,d]; }
  }
  const range = q.split(/\s+(?:to|से|–|-)\s+|\s*\.\.\s*/);
  if (range.length === 2) {
    const a = purchasePeriod(range[0],today), b = purchasePeriod(range[1],today);
    if (a && b && a[0] <= b[1]) return [a[0],b[1]];
    return null;
  }
  const named = /^(\d{1,2})(?:st|nd|rd|th)?\s+([^\s]+)(?:\s+(\d{4}))?$/.exec(q);
  let day = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(q) ? parseDisplayToISO(q) : null;
  if (named && named[2].length >= 3) {
    const index = Math.max(...months.map(names => names.findIndex(name => name.startsWith(named[2]))));
    day = validateAndBuildISO(Number(named[3] || year),index+1,Number(named[1]));
  }
  return day ? [day,day] : null;
}
