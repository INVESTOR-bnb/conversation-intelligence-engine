// Stage 3D-2 — deterministic commercial-authority and timing rules of rre-analysis/4. Every rule here is mirrored, with
// the same wording, by the database contract (private.cd_* in 20261206120000_stage3d_commercial_decision_delivery.sql); the
// parity tests run the same cases through both. These checks are deliberately narrow: they refuse what is CERTAINLY
// wrong (an undeclared commercial term, a commitment without verified seller authority, a date the quoted words do not
// fix). They are NOT semantic safety: a paraphrase outside the lexicon, or a seller quote that is tentative in a way the
// hedge list misses, passes here and is left to the reviewer and the founder.

export const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------ commercial authority
export const TERM_CATEGORIES = ['PRICE', 'DEPOSIT', 'REFUND', 'GUARANTEE', 'AVAILABILITY', 'PAYMENT_TERMS', 'OTHER'] as const;
export const AUTHORITIES = ['PROSPECT_REQUEST', 'SELLER_DISCUSSED', 'PENDING_APPROVAL', 'SELLER_AUTHORIZED'] as const;
export const MESSAGE_USES = ['NONE', 'CONDITIONAL', 'COMMITS'] as const;
export type TermCategory = typeof TERM_CATEGORIES[number];

/**
 * Commercial terms in an outgoing message, by category. JavaScript regular expressions over the lower-cased message;
 * the SQL copy is the same text with \b written \y (PostgreSQL's word boundary). Order matters only for the wording.
 */
export const TERM_PATTERNS: readonly (readonly [TermCategory, string])[] = [
  ['PRICE', String.raw`\bdiscount`],
  ['PRICE', String.raw`\b[0-9]+ ?(%|percent) off\b`],
  ['PRICE', String.raw`\b(knock|take|shave|slash)(ing)? [a-z0-9 ,%]{0,24}\boff\b`],
  ['PRICE', String.raw`\b(reduce|reduced|lower|lowered|drop|dropped|cut|bring down|come down on) (the |your |our |its )?price`],
  ['PRICE', String.raw`\bprice (reduction|cut|drop|match|freeze)`],
  ['PRICE', String.raw`\b(special|best|final|reduced|better|lower|discounted) price\b`],
  ['PRICE', String.raw`\b(hold|keep|freeze|lock) (the |your |this |that )?price\b`],
  ['PRICE', String.raw`\bcheaper\b`],
  ['PRICE', String.raw`\b(free of charge|for free|complimentary|at no (extra |additional )?cost|on the house|on us)\b`],
  ['PRICE', String.raw`\bcash ?back\b`],
  ['PRICE', String.raw`\bfree (delivery|shipping|transport|installation|setup|survey|inspection|service|servicing|maintenance|upgrade|gift|extras?|month|months|trial|session|consultation)\b`],
  ['DEPOSIT', String.raw`\bno deposit\b`],
  ['DEPOSIT', String.raw`\bwithout (a |any |the )?deposit\b`],
  ['DEPOSIT', String.raw`\b(waive|waived|waiving|skip|skipped|reduce|reduced|lower|lowered|smaller|halve|half)( the| your| a| that)? deposit\b`],
  ['DEPOSIT', String.raw`\bdeposit (is |can be |will be )?(waived|not needed|not required|refundable|reduced|optional)\b`],
  ['DEPOSIT', String.raw`\bno need (for|to pay) (a |the |any )?deposit\b`],
  ['REFUND', String.raw`\brefund`],
  ['REFUND', String.raw`\bmoney back\b`],
  ['REFUND', String.raw`\breimburs`],
  ['GUARANTEE', String.raw`\bguarant`],
  ['GUARANTEE', String.raw`\bwarrant(y|ies)\b`],
  ['GUARANTEE', String.raw`\b(i|we) promise\b`],
  ['GUARANTEE', String.raw`\b(i|we) assure you\b`],
  ['AVAILABILITY', String.raw`\b(still|is|are|it's|it is|now|currently|definitely) available\b`],
  ['AVAILABILITY', String.raw`\bin stock\b`],
  ['AVAILABILITY', String.raw`\b(still|we) (have|got) (it|one|them)\b`],
  ['AVAILABILITY', String.raw`\b(hold|keep|reserve|set aside|save)(d)? (it|one|them|the [a-z]+|this [a-z]+) (for you|for your)`],
  ['AVAILABILITY', String.raw`\breserve it\b`],
  ['PAYMENT_TERMS', String.raw`\binstal(l)?ments?\b`],
  ['PAYMENT_TERMS', String.raw`\bpayment plan`],
  ['PAYMENT_TERMS', String.raw`\bpay (in )?(half|part|parts|bits|stages|small small)\b`],
  ['PAYMENT_TERMS', String.raw`\bsplit (the |your )?(payment|cost|price|amount)\b`],
  ['PAYMENT_TERMS', String.raw`\bbalance (later|after|on delivery|when)\b`],
  ['PAYMENT_TERMS', String.raw`\bpay (on|after) delivery\b`],
  ['PAYMENT_TERMS', String.raw`\bpay later\b`],
  ['PAYMENT_TERMS', String.raw`\bspread (the )?(payment|cost)`],
];
const TERM_RES = TERM_PATTERNS.map(([c, p]) => [c, new RegExp(p)] as const);

/** {category, the matched words} for every commercial term in the text (lower-cased). */
export function termHits(textIn: string): { category: TermCategory; match: string }[] {
  const t = norm(textIn).toLowerCase();
  const out: { category: TermCategory; match: string }[] = [];
  for (const [category, re] of TERM_RES) {
    const m = re.exec(t);
    if (m) out.push({ category, match: m[0] });
  }
  return out;
}

/** Words that make a seller's statement tentative, refused or pending: it cannot authorise a commitment. */
export const TENTATIVE = String.raw`\b(can't|cannot|can not|won't|will not|unable|not able|not possible|impossible|no way|maybe|might|may be|perhaps|possibly|probably|not sure|let me (check|ask|see|confirm)|i('ll| will) (check|ask|see|confirm|try)|(ask|check with|confirm with) (my |the |our )?(manager|boss|oga|owner|management|office|accounts?)|management|approval|approve|see if|try to|could be|can't promise|cannot promise|subject to)\b`;
const TENTATIVE_RE = new RegExp(TENTATIVE);
/** A message that only asks or makes something conditional (CONDITIONAL use of a term). */
export const CONDITIONAL_MARK = String.raw`\?|\b(if|whether|check|confirm|ask|find out|let you know|see if|possible|subject to|depends|depending)\b`;
const CONDITIONAL_RE = new RegExp(CONDITIONAL_MARK);

export type Speaker = 'PROSPECT' | 'SELLER' | 'OTHER' | 'UNKNOWN';

/**
 * The commercial-authority problems of an rre-analysis/4 recommendation.
 * terms = recommendation.commercial_terms (may be absent); outgoing = every message meant for the prospect (the
 * follow-up and a SEND_MESSAGE/question draft); speakersOf(quote) = who wrote the evidence that contains the quote
 * (SELLER only for a BUSINESS line of a confirmed transcript or a message the business recorded as sent; UNKNOWN for
 * an unstructured pasted conversation); inEvidence(quote) = the quote appears verbatim (normalised whitespace).
 */
export function commercialProblems(terms: unknown, outgoing: string, speakersOf: (q: string) => Set<Speaker>,
  inEvidence: (q: string) => boolean): string[] {
  const p: string[] = [];
  if (terms !== undefined && terms !== null && !Array.isArray(terms)) {
    return ['recommendation.commercial_terms must be an array or null'];
  }
  const list = (Array.isArray(terms) ? terms : []) as Record<string, unknown>[];
  const covered = new Set<string>();
  list.forEach((t0, i) => {
    const w = `recommendation.commercial_terms[${i}]`;
    const t = t0 && typeof t0 === 'object' && !Array.isArray(t0) ? t0 : null;
    if (!t) { p.push(`${w} must be an object`); return; }
    const extra = Object.keys(t).filter((k) => !['term', 'category', 'authority', 'quote', 'message_use'].includes(k)).sort();
    if (extra.length > 0) p.push(`${w}: unexpected keys ${extra.join(', ')}`);
    if (typeof t.term !== 'string' || !t.term.trim() || t.term.length > 200) p.push(`${w}.term is required (1-200 characters)`);
    const cat = t.category as string, auth = t.authority as string, use = t.message_use as string;
    if (!(TERM_CATEGORIES as readonly string[]).includes(cat)) p.push(`${w}.category must be one of ${TERM_CATEGORIES.join(', ')}`);
    if (!(AUTHORITIES as readonly string[]).includes(auth)) p.push(`${w}.authority must be one of ${AUTHORITIES.join(', ')}`);
    if (!(MESSAGE_USES as readonly string[]).includes(use)) p.push(`${w}.message_use must be NONE, CONDITIONAL or COMMITS`);
    const quote = typeof t.quote === 'string' ? t.quote : '';
    if (!quote.trim() || quote.length > 500) { p.push(`${w}.quote is required: the words in the conversation (1-500 characters)`); return; }
    if (!inEvidence(quote)) { p.push(`${w}.quote does not appear in the conversation`); return; }
    const sp = speakersOf(quote);
    if (auth === 'SELLER_AUTHORIZED') {
      if (!sp.has('SELLER')) {
        p.push(`${w}: SELLER_AUTHORIZED needs the seller's own words (a BUSINESS line of a confirmed transcript or a message the business sent); the speaker of this quote cannot be verified`);
      } else if (sp.size > 1) {
        p.push(`${w}: the quote also appears in words not written by the seller; quote enough of the seller's message to be unambiguous`);
      } else if (TENTATIVE_RE.test(norm(quote).toLowerCase())) {
        p.push(`${w}: the seller's words are tentative, refused or await approval; label it SELLER_DISCUSSED or PENDING_APPROVAL, never SELLER_AUTHORIZED`);
      }
    } else if ((auth === 'SELLER_DISCUSSED' || auth === 'PENDING_APPROVAL') && !sp.has('SELLER') && !sp.has('UNKNOWN')) {
      p.push(`${w}: ${auth} needs words written by the seller`);
    } else if (auth === 'PROSPECT_REQUEST' && !sp.has('PROSPECT') && !sp.has('UNKNOWN')) {
      p.push(`${w}: PROSPECT_REQUEST needs words written by the prospect`);
    }
    if (use === 'COMMITS' && auth !== 'SELLER_AUTHORIZED') {
      p.push(`${w}: a message may commit to a term only when the seller explicitly authorised it (authority ${auth}); write a clarifying or conditional message instead`);
    }
    if (use === 'CONDITIONAL' && !CONDITIONAL_RE.test(norm(outgoing).toLowerCase())) {
      p.push(`${w}: message_use CONDITIONAL, but the message neither asks nor makes the term conditional`);
    }
    if (use === 'CONDITIONAL' || use === 'COMMITS') covered.add(cat);
  });
  const seen = new Set<string>();
  for (const h of termHits(outgoing)) {
    if (covered.has(h.category) || seen.has(h.category)) continue;
    seen.add(h.category);
    p.push(`the message mentions a ${h.category} term ("${h.match}") that recommendation.commercial_terms does not declare (unauthorised commercial term)`);
  }
  return p;
}

// ------------------------------------------------------------------ timing
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = String.raw`(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)`;
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14 };

const ymd = (y: number, m: number, d: number): string | null => {
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
};
const monthOf = (w: string) => MONTHS.findIndex((m) => m.startsWith(w.slice(0, 3))) + 1;
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** day/month order of a numeric date: day first unless only month-first is possible; both ≤ 12 and different = ambiguous. */
function numericDate(a: number, b: number, y: number | null): { day: number; month: number; year: number | null } | 'AMBIGUOUS' | null {
  if (a < 1 || b < 1 || a > 31 || b > 31) return null;
  if (a > 12 && b <= 12) return { day: a, month: b, year: y };
  if (b > 12 && a <= 12) return { day: b, month: a, year: y };
  if (a > 12 && b > 12) return null;
  return a === b ? { day: a, month: a, year: y } : 'AMBIGUOUS';
}

/**
 * The full calendar date at the START of a chat date label or timestamp ("12 November 2026", "Friday, 11 December
 * 2026", "2026-12-11", "13/11/2026 14:02"), or null: relative labels ("Today", "Yesterday", "Friday") and ambiguous
 * numeric dates (03/04/2026) are never a reliable written date.
 */
export function fullDate(label: string | null | undefined): string | null {
  if (!label) return null;
  const s = norm(label).toLowerCase().replace(/^\[/, '').replace(/^(sunday|monday|tuesday|wednesday|thursday|friday|saturday),? /, '');
  let m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?![0-9])/.exec(s);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = new RegExp(String.raw`^([0-9]{1,2})(st|nd|rd|th)? (of )?${MONTH_RE}\b,? ([0-9]{4})(?![0-9])`).exec(s);
  if (m) return ymd(+m[5], monthOf(m[4]), +m[1]);
  m = new RegExp(String.raw`^${MONTH_RE}\b ([0-9]{1,2})(st|nd|rd|th)?,? ([0-9]{4})(?![0-9])`).exec(s);
  if (m) return ymd(+m[4], monthOf(m[1]), +m[2]);
  m = /^([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{4})(?![0-9])/.exec(s);
  if (m) {
    const n = numericDate(+m[1], +m[2], +m[3]);
    return n && n !== 'AMBIGUOUS' ? ymd(n.year!, n.month, n.day) : null;
  }
  return null;
}

export type DayExpr =
  | { kind: 'DATE'; text: string; day: number; month: number | null; year: number | null }
  | { kind: 'OFFSET'; text: string; days: number }
  | { kind: 'WEEKDAY'; text: string; weekday: number }
  | { kind: 'UNRESOLVABLE'; text: string };

/**
 * Day expressions, in the order they are taken (a match is replaced by " # " so later patterns cannot reuse its words).
 * JavaScript syntax over the lower-cased quote; the SQL copy is the same text with \b written \y.
 */
export const DAY_PATTERNS: readonly (readonly [string, string])[] = [
  ['ISO', String.raw`([0-9]{4})-([0-9]{2})-([0-9]{2})(?![0-9])`],
  ['NUMERIC', String.raw`(?<![0-9/])([0-9]{1,2})/([0-9]{1,2})(/([0-9]{2,4}))?(?![0-9/])`],
  ['DAY_MONTH', String.raw`\b([0-9]{1,2})(st|nd|rd|th)? (of )?${MONTH_RE}\b(,? ([0-9]{4}))?`],
  ['MONTH_DAY', String.raw`\b${MONTH_RE}\b ([0-9]{1,2})(st|nd|rd|th)?\b(,? ([0-9]{4}))?`],
  ['ORDINAL', String.raw`\b(the )?([0-9]{1,2})(st|nd|rd|th)\b`],
  ['NEXT_TOMORROW', String.raw`\bnext tomorrow\b`],
  ['DAY_AFTER', String.raw`\b(the )?day after tomorrow\b`],
  ['TOMORROW', String.raw`\b(tomorrow|tmrw|tmr|tomoro|tomorow)\b`],
  ['TODAY', String.raw`\b(today|tonight|this (morning|afternoon|evening)|later today)\b`],
  ['IN_N', String.raw`\bin ([0-9]{1,2}|a|an|one|two|three|four|five|six|seven|ten|fourteen) (day|days|week|weeks)\b`],
  ['WEEKDAY', String.raw`\b(next |this |coming |on )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b`],
  ['RANGE', String.raw`\b(next week|this week|weekend|next month|this month|end of (the )?(week|month)|month end|month-end|payday|pay day|salary|few days|couple of days|few weeks|soon|later)\b`],
];

function dayExpr(id: string, m: RegExpExecArray): DayExpr {
  const text = m[0].trim();
  switch (id) {
    case 'ISO': return { kind: 'DATE', text, day: +m[3], month: +m[2], year: +m[1] };
    case 'NUMERIC': {
      const n = numericDate(+m[1], +m[2], m[4] ? year4(m[4]) : null);
      return n && n !== 'AMBIGUOUS' ? { kind: 'DATE', text, day: n.day, month: n.month, year: n.year } : { kind: 'UNRESOLVABLE', text };
    }
    case 'DAY_MONTH': return { kind: 'DATE', text, day: +m[1], month: monthOf(m[4]), year: m[6] ? +m[6] : null };
    case 'MONTH_DAY': return { kind: 'DATE', text, day: +m[2], month: monthOf(m[1]), year: m[5] ? +m[5] : null };
    case 'ORDINAL': return { kind: 'DATE', text, day: +m[2], month: null, year: null };
    case 'DAY_AFTER': return { kind: 'OFFSET', text, days: 2 };
    case 'TOMORROW': return { kind: 'OFFSET', text, days: 1 };
    case 'TODAY': return { kind: 'OFFSET', text, days: 0 };
    case 'IN_N': {
      const n = /^[0-9]+$/.test(m[1]) ? +m[1] : NUMBER_WORDS[m[1]];
      return { kind: 'OFFSET', text, days: m[2].startsWith('week') ? 7 * n : n };
    }
    case 'WEEKDAY': return m[1] === 'next ' ? { kind: 'UNRESOLVABLE', text } : { kind: 'WEEKDAY', text, weekday: WEEKDAYS.indexOf(m[2]) };
    default: return { kind: 'UNRESOLVABLE', text }; // NEXT_TOMORROW (Nigerian English: the day after tomorrow), RANGE
  }
}

/** Every day expression in a timing quote. */
export function dayExpressions(quote: string): DayExpr[] {
  let s = ` ${norm(quote).toLowerCase()} `;
  const out: DayExpr[] = [];
  for (const [id, p] of DAY_PATTERNS) {
    const re = new RegExp(p);
    for (let m = re.exec(s); m; m = re.exec(s)) {
      out.push(dayExpr(id, m));
      s = `${s.slice(0, m.index)} # ${s.slice(m.index + m[0].length)}`;
    }
  }
  return out;
}

/**
 * The timing problems of a GROUNDED follow-up with a send_date: the date must be the one the quoted words fix, counted
 * from the day they were written (written = a reliable full date of the quoted message, or null). Never the analysis date.
 */
export function timingQuoteProblems(quote: string, sendDate: string, written: string | null): string[] {
  const w = 'recommendation.follow_up.send_date';
  const ex = dayExpressions(quote);
  if (ex.length === 0) return [`${w}: timing_quote states no day or date; a date the conversation does not state is not GROUNDED (use FOUNDER_CONFIRM or an event condition)`];
  const bad = ex.find((e) => e.kind === 'UNRESOLVABLE');
  if (bad) return [`${w}: "${bad.text}" in timing_quote does not fix one day (ambiguous or a range); use FOUNDER_CONFIRM`];
  const p: string[] = [];
  const [y, mo, d] = sendDate.split('-').map(Number);
  let fixed = false;
  for (const e of ex) {
    if (e.kind === 'DATE') {
      fixed = true;
      if (e.day !== d || (e.month !== null && e.month !== mo) || (e.year !== null && e.year !== y)) {
        p.push(`${w} ${sendDate} does not match the date "${e.text}" stated in timing_quote`);
      }
    } else if (e.kind === 'WEEKDAY' && ex.some((x) => x.kind === 'DATE' && x.month !== null)) {
      if (dow(sendDate) !== e.weekday) p.push(`${w} ${sendDate} is not a ${WEEKDAYS[e.weekday]} ("${e.text}")`);
    }
  }
  const rel = ex.filter((e) => e.kind === 'OFFSET' || (e.kind === 'WEEKDAY' && !ex.some((x) => x.kind === 'DATE' && x.month !== null)));
  if (rel.length > 0) {
    if (!written) {
      return [`${w}: "${rel[0].text}" is relative and the day it was written is not reliably known (no full chat date for that message); the date cannot be resolved: use FOUNDER_CONFIRM`];
    }
    for (const e of rel) {
      let expected: string | null = null;
      if (e.kind === 'OFFSET') expected = addDays(written, e.days);
      else if (e.kind === 'WEEKDAY') {
        const delta = (e.weekday - dow(written) + 7) % 7;
        if (delta === 0) { p.push(`${w}: "${e.text}" was written on a ${WEEKDAYS[e.weekday]} (${written}): today or a week later is ambiguous; use FOUNDER_CONFIRM`); continue; }
        expected = addDays(written, delta);
      }
      if (expected && expected !== sendDate) p.push(`${w} ${sendDate} does not match "${e.text}" written on ${written} (expected ${expected})`);
    }
    fixed = true;
  }
  if (!fixed) p.push(`${w}: timing_quote states no day or date; a date the conversation does not state is not GROUNDED (use FOUNDER_CONFIRM or an event condition)`);
  return p;
}
