// "Best guess from stored data": the model reads what is written; this picks the closest entry from a list we control
// (units, trailers, drivers, provinces/states, places, customers). Pure, shared by the SPA mock and the Worker.
// A guess never creates an alias: new spellings still need a manager's approval.

export interface Candidate<T = string> {
  value: T
  label: string
  /** Strings this candidate answers to (unit number, approved aliases, a driver's full name...). */
  keys: string[]
}

export interface Match<T = string> {
  candidate: Candidate<T>
  /** 0..1, how close the best key is to what was read. */
  score: number
}

export interface MatchResult<T = string> {
  best: Match<T> | null
  /** Next best options for the dropdown, best first. */
  alternatives: Match<T>[]
  /** What was read, normalised. */
  read: string
}

export type MatchKind = 'code' | 'name' | 'text'

/** "R-5004" → "R5004", "1,234,560 km" → "1234560", " nathaniel  m " → "NATHANIEL M". */
export function normalize(s: string | null | undefined, kind: MatchKind = 'text'): string {
  if (!s) return ''
  let t = s.toUpperCase().trim()
  if (kind === 'code') return t.replace(/\b(KM|KMS|L|LTR|GAL)\b/g, '').replace(/[^A-Z0-9]/g, '')
  t = t.replace(/[.,'’"()]/g, ' ').replace(/[^A-Z0-9 &/-]/g, '').replace(/\s+/g, ' ').trim()
  return t
}

// Characters handwriting (and models reading it) confuse. A swap between them costs less than an arbitrary one.
const CONFUSABLE: string[] = ['17', '1I', '1L', 'IL', '35', '49', '06', '0O', '0D', '0Q', 'OQ', 'OD', '58', '5S', '2Z', '6G', '8B', '3B', 'UV', 'MN', 'MH', 'CG', 'EF', 'YV', '7T', '4Y', '9G', '1T']
const confusable = new Set(CONFUSABLE.flatMap((p) => [p, `${p[1]}${p[0]}`]))
const subCost = (a: string, b: string) => (a === b ? 0 : confusable.has(`${a}${b}`) ? 0.35 : 1)

/** Edit distance where insert/delete cost 1 and a confusable swap 0.35. */
export function weightedDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + subCost(a[i - 1]!, b[j - 1]!))
    prev = cur
  }
  return prev[n]!
}

export function similarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  return Math.max(0, 1 - weightedDistance(a, b) / Math.max(a.length, b.length))
}

/** Names: each read token against its best candidate token, so "Nathaniel M" still finds "Nathaniel Martin Reyes". */
function nameSimilarity(read: string, key: string): number {
  const r = read.split(' ').filter(Boolean)
  const k = key.split(' ').filter(Boolean)
  if (!r.length || !k.length) return 0
  const tokenScore = (t: string) =>
    Math.max(
      ...k.map((c) => {
        if (t.length === 1) return c.startsWith(t) ? 0.9 : 0 // an initial
        if (c.startsWith(t) && t.length >= 3) return 0.92
        return similarity(t, c)
      }),
    )
  const scores = r.map(tokenScore)
  // Weight by token length so a surname counts more than an initial; a missing surname costs a little.
  const weight = r.map((t) => Math.max(1, t.length))
  const avg = scores.reduce((s, x, i) => s + x * weight[i]!, 0) / weight.reduce((a, b) => a + b, 0)
  const coverage = Math.min(1, r.length / k.length)
  return Math.max(similarity(read, key), avg * (0.85 + 0.15 * coverage))
}

const prefix = (s: string) => /^[A-Z]*/.exec(s)![0]

export function matchBest<T>(read: string | null | undefined, candidates: Candidate<T>[], kind: MatchKind = 'text', limit = 3): MatchResult<T> {
  const r = normalize(read, kind)
  if (!r) return { best: null, alternatives: [], read: r }
  const scored = candidates
    .map((c) => {
      const score = Math.max(0, ...c.keys.map((k) => {
        const key = normalize(k, kind)
        if (kind === 'name') return nameSimilarity(r, key)
        if (kind === 'code' && prefix(r) !== prefix(key)) {
          // Same number with or without a letter prefix (R5024 / 2024): the fleet writes trailers both ways, so this
          // is the likely meaning, but it still shows as a guess (an alias needs a manager's approval).
          if (r.slice(prefix(r).length) === key.slice(prefix(key).length) && r.length - prefix(r).length >= 3) return 0.9
          // Otherwise a different letter prefix (R5024 vs 7102, V701 vs 101) is a different series, not a typo.
          return similarity(r, key) - 0.12
        }
        return similarity(r, key)
      }))
      return { candidate: c, score: Math.round(score * 100) / 100 }
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
  const top = scored[0]
  // Below this a "guess" is noise: show what was read and let the reviewer pick.
  const best = top && top.score >= 0.5 ? top : null
  return { best, alternatives: scored.slice(best ? 1 : 0, limit + (best ? 1 : 0)), read: r }
}

/** A read field's confidence once matched: the model's own confidence times how well it matched the list. */
export function combinedConfidence(modelConfidence: number | null | undefined, matchScore: number | null | undefined): number | null {
  if (modelConfidence == null && matchScore == null) return null
  return Math.round((modelConfidence ?? 1) * (matchScore ?? 1) * 100) / 100
}

// Provinces and states seen on the envelopes; the province/state km grid lists these.
export const REGIONS: Candidate[] = [
  ['AB', 'Alberta'], ['BC', 'British Columbia'], ['MB', 'Manitoba'], ['NB', 'New Brunswick'], ['NL', 'Newfoundland'], ['NS', 'Nova Scotia'],
  ['ON', 'Ontario'], ['PE', 'Prince Edward Island'], ['QC', 'Quebec', 'PQ'], ['SK', 'Saskatchewan'], ['NT', 'Northwest Territories'], ['YT', 'Yukon'],
  ['AL', 'Alabama'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['FL', 'Florida'],
  ['GA', 'Georgia'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'],
  ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'],
  ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['NY', 'New York'],
  ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'],
  ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
].map(([code, ...names]) => ({ value: code!, label: code!, keys: [code!, ...names] }))

export const CANADA = new Set(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'ON', 'PE', 'QC', 'SK', 'NT', 'YT'])

/** Fuel units follow the country: litres at Canadian stations, US gallons in the States (72/72 lines in the spike). */
export function unitForRegion(region: string | null | undefined): 'L' | 'gal' | null {
  if (!region) return null
  return CANADA.has(region) ? 'L' : REGIONS.some((r) => r.value === region) ? 'gal' : null
}

/** Words a town name is written with or without: Google says "Saint Malo", OpenStreetMap "St. Malo". */
const TOWN_WORDS: Record<string, string> = { saint: 'st', sainte: 'ste', mount: 'mt', fort: 'ft' }

/** "Saint-Malo" / "St. Malo" / "ST MALO" → "st malo"; accents, full stops, hyphens and apostrophes don't count. */
export function townKey(name: string | null | undefined): string {
  if (!name) return ''
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.\-'’]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => TOWN_WORDS[w] ?? w)
    .join(' ')
}

/** The same town however it is spelled (see townKey). Blank never matches. */
export const sameTown = (a: string | null | undefined, b: string | null | undefined) => {
  const k = townKey(a)
  return k !== '' && k === townKey(b)
}

/** Street-type and direction words, written in full or short; left out when comparing street names. */
const STREET_NOISE = new Set([
  'road', 'rd', 'street', 'st', 'avenue', 'ave', 'av', 'drive', 'dr', 'boulevard', 'blvd', 'circle', 'cir', 'crescent', 'cres',
  'parkway', 'pkwy', 'lane', 'ln', 'way', 'court', 'ct', 'place', 'pl', 'trail', 'trl', 'terrace', 'ter', 'highway', 'hwy',
  'route', 'rte', 'rue', 'chemin', 'ch', 'boul', 'bd',
  'north', 'south', 'east', 'west', 'n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'northeast', 'northwest', 'southeast', 'southwest',
])

/** Name words the postal style shortens ("Poplar Bluff Rd" / "POPLAR Blf Rd"). */
const STREET_WORDS: Record<string, string> = { bluff: 'blf', point: 'pt', creek: 'crk', lake: 'lk', ridge: 'rdg', heights: 'hts', valley: 'vly', centre: 'ctr', center: 'ctr', industrial: 'ind', junction: 'jct', meadow: 'mdw', meadows: 'mdws', springs: 'spgs', spring: 'spg' }

/**
 * "10 Hillcrest Road" / "Mountain View Rd" → "mountainview": no house number, street-type or direction words, spaces
 * or punctuation. Numbers in the name stay ("Manitoba 23" → "manitoba23", never "manitoba").
 */
export function streetKey(street: string | null | undefined): string {
  if (!street) return ''
  const words = street
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,\-'’#]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length > 1 && /^\d+[a-z]?$/.test(words[0]!)) words.shift()
  return words.filter((w) => !STREET_NOISE.has(w)).map((w) => STREET_WORDS[w] ?? TOWN_WORDS[w] ?? w).join('')
}

/** The same street however it is written (see streetKey). Blank never matches. */
export const sameStreet = (a: string | null | undefined, b: string | null | undefined) => {
  const k = streetKey(a)
  return k !== '' && k === streetKey(b)
}

/**
 * Bigger towns per province/state, offered when a town search finds nothing ("No town called Centreport"): a person
 * who doesn't know the nearest small town can still pick a bigger one. Names only; picking one runs the normal town
 * search, so the pin still comes from OpenStreetMap. Covers Canada and the states around Fleet Ops's lanes.
 */
export const MAIN_TOWNS: Record<string, string[]> = {
  MB: ['Winnipeg', 'Brandon', 'Steinbach', 'Portage la Prairie', 'Winkler', 'Selkirk', 'Thompson'],
  SK: ['Regina', 'Saskatoon', 'Moose Jaw', 'Yorkton', 'Swift Current', 'Prince Albert', 'Estevan'],
  AB: ['Calgary', 'Edmonton', 'Red Deer', 'Lethbridge', 'Medicine Hat', 'Grande Prairie', 'Lloydminster'],
  BC: ['Vancouver', 'Surrey', 'Abbotsford', 'Kamloops', 'Kelowna', 'Prince George', 'Cranbrook'],
  ON: ['Toronto', 'Mississauga', 'Hamilton', 'London', 'Windsor', 'Ottawa', 'Thunder Bay', 'Kenora'],
  QC: ['Montreal', 'Laval', 'Quebec City', 'Gatineau', 'Sherbrooke', 'Drummondville', 'Trois-Rivieres'],
  NB: ['Moncton', 'Saint John', 'Fredericton', 'Edmundston', 'Woodstock'],
  NS: ['Halifax', 'Truro', 'Sydney', 'Amherst'],
  PE: ['Charlottetown', 'Summerside'],
  NL: ["St. John's", 'Corner Brook', 'Gander'],
  NT: ['Yellowknife', 'Hay River'],
  YT: ['Whitehorse'],
  ND: ['Fargo', 'Grand Forks', 'Bismarck', 'Minot', 'Pembina', 'Jamestown'],
  MN: ['Minneapolis', 'Saint Paul', 'Duluth', 'Moorhead', 'St. Cloud', 'Rochester'],
  SD: ['Sioux Falls', 'Rapid City', 'Aberdeen', 'Watertown'],
  MT: ['Billings', 'Great Falls', 'Missoula', 'Bozeman', 'Sweet Grass'],
  WI: ['Milwaukee', 'Madison', 'Green Bay', 'Eau Claire', 'La Crosse'],
  IA: ['Des Moines', 'Cedar Rapids', 'Sioux City', 'Davenport'],
  NE: ['Omaha', 'Lincoln', 'Grand Island', 'North Platte'],
  IL: ['Chicago', 'Rockford', 'Joliet', 'Peoria', 'Springfield'],
  MI: ['Detroit', 'Grand Rapids', 'Lansing', 'Port Huron', 'Sault Ste. Marie'],
  WA: ['Seattle', 'Spokane', 'Tacoma', 'Blaine'],
  ID: ['Boise', 'Idaho Falls', 'Coeur d’Alene'],
  NY: ['Buffalo', 'Rochester', 'Syracuse', 'Albany', 'New York'],
}
