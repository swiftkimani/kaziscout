import {
  COUNTRIES,
  detectCountries,
  findStatedRestriction,
  judgeRemoteRestriction,
} from '../boards/countries.js';
import type { Evaluation, JobEvaluator, Profile, ScorableJob, ScoreBreakdown } from './types.js';
import { findWarningSigns } from './warning-signs.js';

const WEIGHTS = { title: 0.35, skills: 0.35, location: 0.2, freshness: 0.1 } as const;
const DAY_MS = 24 * 60 * 60 * 1000;
// A job the person cannot take because of where it is can never rank as a good match.
const UNREACHABLE_LOCATION_CAP = 2;
// Words too common in job titles to count as a match on their own.
const STOP_WORDS = new Set(['and', 'the', 'of', 'for', 'to', 'in', 'a', 'an', 'at', 'with', 'or']);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

/** True when `phrase` appears in `haystack` as whole words ("java" must not match "javascript"). */
function containsPhrase(haystack: string, phrase: string): boolean {
  const escaped = phrase
    .trim()
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return false;
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(haystack);
}

/** Best overlap between the job title and any one of the titles the person is targeting. */
function scoreTitle(jobTitle: string, targetTitles: string[]): number {
  const jobWords = new Set(tokens(jobTitle));
  let best = 0;
  for (const target of targetTitles) {
    const targetWords = tokens(target);
    if (targetWords.length === 0) continue;
    const hits = targetWords.filter((word) => jobWords.has(word)).length;
    best = Math.max(best, hits / targetWords.length);
  }
  return best;
}

function scoreRemoteLocation(
  job: ScorableJob,
  profile: Profile,
): { value: number; reason: string } {
  if (!profile.isRemoteOk) {
    return { value: 0.2, reason: 'Remote role, but your profile says on-site only' };
  }
  const eligibility = judgeRemoteRestriction(job.location, profile.countries);
  switch (eligibility.kind) {
    case 'open':
      return scoreUnrestrictedRemote(job, profile);
    case 'match':
      return { value: 1, reason: `Remote role open to ${eligibility.place}` };
    case 'excluded':
      return { value: 0, reason: `Remote, but limited to ${eligibility.place}` };
    case 'unclear':
      return {
        value: 0.5,
        reason: `Remote, limited to "${eligibility.place}". Check that you qualify`,
      };
  }
}

/** A role located only as "Remote" may still state a limit in its text, so that is checked too. */
function scoreUnrestrictedRemote(
  job: ScorableJob,
  profile: Profile,
): { value: number; reason: string } {
  const stated = findStatedRestriction(job.body);
  const eligibility = stated ? judgeRemoteRestriction(stated, profile.countries) : undefined;
  if (eligibility?.kind === 'excluded') {
    return { value: 0, reason: `Remote, but the posting asks for: ${stated}` };
  }
  if (eligibility?.kind === 'match') {
    return { value: 1, reason: `Remote role, and the posting asks for: ${stated}` };
  }
  return { value: 1, reason: 'Remote role with no region limit stated' };
}

// Enough names to say where a role is without the reason running on.
const NAMED_PLACES_SHOWN = 3;
const listOfNames = new Intl.ListFormat('en-GB', { type: 'conjunction' });

const nameOf = (code: string): string => COUNTRIES[code] ?? code;

/** The job's stored country first, then any others its location names, such as "Kenya, Uganda". */
function countriesOf(job: ScorableJob): string[] {
  const named = detectCountries(job.location ?? '', 'world');
  if (!job.countryCode) return named;
  return [job.countryCode, ...named.filter((code) => code !== job.countryCode)];
}

function describeCountries(codes: string[]): string {
  const names = codes.slice(0, NAMED_PLACES_SHOWN).map(nameOf);
  const others = codes.length - names.length;
  if (others === 1) names.push('1 other country');
  if (others > 1) names.push(`${others} other countries`);
  return listOfNames.format(names);
}

function scoreLocation(job: ScorableJob, profile: Profile): { value: number; reason: string } {
  if (job.isRemote) return scoreRemoteLocation(job, profile);
  const countries = countriesOf(job);
  if (countries.length === 0) {
    return { value: 0.5, reason: 'The posting does not state a country' };
  }
  const yours = countries.find((code) => profile.countries.includes(code));
  if (yours) return { value: 1, reason: `Based in ${nameOf(yours)}, one of your countries` };
  const where = describeCountries(countries);
  return countries.length === 1
    ? { value: 0, reason: `Based in ${where}, which is not in your profile` }
    : { value: 0, reason: `Based in ${where}, none of them in your profile` };
}

function scoreFreshness(listedAt: Date, now: Date): number {
  const ageDays = (now.getTime() - listedAt.getTime()) / DAY_MS;
  if (ageDays <= 7) return 1;
  if (ageDays <= 30) return 0.6;
  return 0.2;
}

const ADVICE: Readonly<Record<keyof ScoreBreakdown, string>> = {
  title: 'add this kind of role to the titles you want, if it interests you',
  skills: 'add any of its skills you really have to your profile',
  location: 'check whether you can work from where it is',
  freshness: 'apply soon, as it has been listed a while',
};
// Advice is for the middle ground: a strong match needs none, and a poor one is not worth chasing.
const ADVICE_FROM = 2.5;
const ADVICE_BELOW = 4;

/** For a middling score, the one or two parts holding it back, as something the person can act on. */
function adviceFor(score: number, breakdown: ScoreBreakdown): string | undefined {
  if (score < ADVICE_FROM || score >= ADVICE_BELOW) return undefined;
  const weakest = (Object.keys(WEIGHTS) as (keyof ScoreBreakdown)[])
    .map((part) => ({ part, lost: WEIGHTS[part] * (1 - breakdown[part]) }))
    .filter(({ lost }) => lost >= 0.05)
    .sort((a, b) => b.lost - a.lost)
    .slice(0, 2)
    .map(({ part }) => ADVICE[part]);
  return weakest.length > 0 ? `To raise this: ${weakest.join('; ')}.` : undefined;
}

function verdictFor(score: number): string {
  if (score >= 4) return 'Strong match. Worth applying.';
  if (score >= 3) return 'Reasonable match. Read the posting before deciding.';
  if (score >= 2) return 'Weak match. Probably not worth your time.';
  return 'Poor match.';
}

/** Scores a job with keyword overlap only. Pure, offline, and the same input gives the same score. */
export function scoreHeuristically(job: ScorableJob, profile: Profile, now: Date): Evaluation {
  const haystack = `${job.title}\n${job.body}`.toLowerCase();
  const matchedSkills = profile.skills.filter((skill) => containsPhrase(haystack, skill));
  const skillsValue = profile.skills.length > 0 ? matchedSkills.length / profile.skills.length : 0;
  // Postings list a handful of skills, so matching half of a long skills list is already strong.
  const skillsScore = Math.min(1, skillsValue * 2);
  const titleScore = scoreTitle(job.title, profile.targetTitles);
  const location = scoreLocation(job, profile);
  const freshness = scoreFreshness(job.listedAt, now);

  const total =
    WEIGHTS.title * titleScore +
    WEIGHTS.skills * skillsScore +
    WEIGHTS.location * location.value +
    WEIGHTS.freshness * freshness;
  const uncapped = Math.round((1 + 4 * total) * 10) / 10;
  const score = location.value === 0 ? Math.min(uncapped, UNREACHABLE_LOCATION_CAP) : uncapped;

  const strengths: string[] = [];
  const gaps: string[] = [];
  if (titleScore >= 0.5) strengths.push('The title is close to a role you are targeting');
  else gaps.push('The title is not close to any role you are targeting');
  if (matchedSkills.length > 0) strengths.push(`Mentions ${matchedSkills.join(', ')}`);
  else gaps.push('None of your listed skills appear in the posting');
  (location.value >= 0.5 ? strengths : gaps).push(location.reason);
  if (freshness < 0.6) gaps.push('Listed more than 30 days ago, so it may be closed');

  const breakdown = { title: titleScore, skills: skillsScore, location: location.value, freshness };
  const warnings = findWarningSigns(job.body);

  return {
    score,
    evaluator: 'heuristic',
    breakdown,
    advice: adviceFor(score, breakdown),
    warnings: warnings.length > 0 ? warnings : undefined,
    verdict:
      warnings.length > 0 ? `Check this one carefully. ${verdictFor(score)}` : verdictFor(score),
    strengths,
    gaps,
    matchedSkills,
  };
}

export class HeuristicEvaluator implements JobEvaluator {
  constructor(private readonly now: () => Date = () => new Date()) {}

  evaluate(job: ScorableJob, profile: Profile): Promise<Evaluation> {
    return Promise.resolve(scoreHeuristically(job, profile, this.now()));
  }
}
