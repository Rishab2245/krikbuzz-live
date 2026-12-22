/**
 * Two-layer chat moderation:
 *  1. a fast local filter (abuse, slurs, threats, common Hindi/Hinglish gaalis, leetspeak),
 *     which works with no LLM and catches the obvious cases in microseconds
 *  2. an LLM classifier for everything else (insults, harassment, hate phrased politely)
 * If the LLM is down we fail open for messages that passed layer 1: chat stays usable and
 * the local filter is still the safety net. That trade-off is documented in the README.
 */

const BLOCKLIST = [
  'fuck', 'fck', 'fuk', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'cunt', 'whore', 'slut',
  'motherfucker', 'retard', 'nigger', 'nigga', 'faggot',
  'chutiya', 'chutiye', 'madarchod', 'bhenchod', 'behenchod', 'bhosdike', 'bhosdi', 'gandu', 'randi', 'harami',
  'lavde', 'lund', 'bsdk',
];
const THREATS = [
  /\bi('?ll| will)? ?kill (you|u)\b/, /\bgo die\b/, /\bkys\b/, /\brape\b/,
  /\bkill (yo)?urself\b/, /\b(hope|wish) (you|u) die\b/, /\bi know where (you|u) live\b/,
];
// Insults aimed at a person ("you are an idiot", "ur such a loser"). Criticism of play
// ("that shot was stupid", "umpire is blind lol") is allowed, so we only block when the
// insult is attached to "you"/"ur" or is used as a name-call ("shut up, moron").
const INSULTS = 'idiot|idiots|moron|morons|stupid|dumb|dumbass|loser|losers|pathetic|scum|trash|garbage|clown|joker|ugly|fatso|chamar|kutta|kutte|kamina|kamine|ullu|bewakoof|gadha|nalayak';
const PERSONAL_INSULT = [
  new RegExp(`\\b(you|u|ur|youre|your|yo|tu|tum|tera|teri)( (are|r|re|is|such|so|an?|a|big|total|complete|absolute|bloody|hai|ho|sala|saala))* (${INSULTS})\\b`),
  new RegExp(`\\b(${INSULTS}) (you|u)\\b`),
  new RegExp(`\\bshut up( (you|u))?( (an?|you|u))? (${INSULTS})\\b`),
];

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

export function normalise(text) {
  return String(text)
    .toLowerCase()
    .replace(/[013457@$!]/g, (c) => LEET[c] || c)
    .replace(/(.)\1{2,}/g, '$1$1') // fuuuuck -> fuuck
    .replace(/[^a-z\s]/g, ' ');
}

export function localModeration(text) {
  const norm = normalise(text);
  // join spelled-out letters back together: "f u c k" -> "fuck"
  const tokens = [];
  let letters = '';
  for (const t of norm.split(/\s+/).filter(Boolean)) {
    if (t.length === 1) {
      letters += t;
      continue;
    }
    if (letters) tokens.push(letters);
    letters = '';
    tokens.push(t);
  }
  if (letters) tokens.push(letters);
  const words = tokens.flatMap((w) => [w, w.replace(/(.)\1/g, '$1')]);
  for (const bad of BLOCKLIST) {
    const hit = bad.length <= 4 ? words.some((w) => w === bad || w === `${bad}s`) : words.some((w) => w.includes(bad));
    if (hit) return { allowed: false, reason: 'abusive language' };
  }
  if (words.some((w) => /^(fuck|fuk|fck)/.test(w))) return { allowed: false, reason: 'abusive language' };
  if (THREATS.some((re) => re.test(norm))) return { allowed: false, reason: 'threat or harassment' };
  const joined = tokens.join(' ').replace(/\byou re\b/g, 'youre');
  if (PERSONAL_INSULT.some((re) => re.test(joined))) return { allowed: false, reason: 'insult aimed at a person' };
  return { allowed: true, reason: null };
}

const SYSTEM = `You are a strict moderator for a family-friendly live cricket fan chat.
Block messages containing: abuse or insults aimed at people (players, fans, umpires), hate or slurs (any language, including Hindi/Hinglish), sexual content, threats, or doxxing.
Allow: banter, criticism of play or of decisions, excitement, mild frustration, sarcasm and cricket talk.
Examples to ALLOW: "what a terrible shot", "umpire is blind lol", "our bowlers are useless today", "Kites fans crying now 😂".
Examples to BLOCK: "you are a stupid idiot", "go die", slurs about religion, caste, region or gender, sexual remarks.
When unsure, allow.
Reply with JSON only: {"allowed": true|false, "reason": "<short reason>"}`;

export function createModerator({ llm, log = console }) {
  return async function moderate(text) {
    const local = localModeration(text);
    if (!local.allowed) return { ...local, layer: 'local' };
    if (!llm) return { allowed: true, reason: null, layer: 'local' };
    try {
      const out = await llm.json(
        [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: text },
        ],
        { maxTokens: 40, temperature: 0, timeoutMs: 3500 },
      );
      if (out && out.allowed === false) return { allowed: false, reason: out.reason || 'flagged by moderation', layer: 'ai' };
      return { allowed: true, reason: null, layer: 'ai' };
    } catch (err) {
      log.debug?.('moderation llm failed, failing open', err.message);
      return { allowed: true, reason: null, layer: 'local' };
    }
  };
}
