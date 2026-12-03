export type AudioLang = 'id' | 'en';

export interface LanguageSpeechProfile {
  lang: AudioLang;
  primaryLocale: string;
  /** Base rate multiplier so 1.0x UI speed matches each language's natural cadence */
  baseRate: number;
  /** Subtle pitch tuning for clearer vowel/consonant articulation per language */
  pitch: number;
  /** Ranked voice name keywords (highest priority first) */
  preferredKeywords: string[];
}

export const SPEECH_PROFILES: Record<AudioLang, LanguageSpeechProfile> = {
  id: {
    lang: 'id',
    primaryLocale: 'id-ID',
    baseRate: 0.91,
    pitch: 1.03,
    preferredKeywords: [
      'gadis', // Microsoft Gadis Online (Natural) - id-ID
      'ardi', // Microsoft Ardi Online (Natural) - id-ID
      'google bahasa indonesia',
      'damayanti', // Apple macOS/iOS Indonesian voice
      'natural',
      'neural',
      'online',
      'google',
    ],
  },
  en: {
    lang: 'en',
    primaryLocale: 'en-US',
    baseRate: 0.97,
    pitch: 0.99,
    preferredKeywords: [
      'aria', // Microsoft Aria Online (Natural) - en-US
      'jenny', // Microsoft Jenny Online (Natural) - en-US
      'guy', // Microsoft Guy Online (Natural) - en-US
      'ava', // Microsoft Ava Online (Natural) - en-US
      'andrew', // Microsoft Andrew Online (Natural) - en-US
      'sonia', // Microsoft Sonia Online (Natural) - en-GB
      'ryan', // Microsoft Ryan Online (Natural) - en-GB
      'google us english',
      'google uk english female',
      'google uk english male',
      'samantha', // Apple macOS/iOS natural voice
      'daniel', // Apple UK natural voice
      'natural',
      'neural',
      'online',
      'google',
    ],
  },
};

const LOW_QUALITY_SYNTH_PATTERNS = [
  'espeak',
  'festival',
  'mbrola',
  'flite',
  'pico',
  'speech-dispatcher',
];

const VOICE_STORAGE_PREFIX = 'minrock-tts-voice:';

export function normalizeAudioLang(raw: string | undefined | null): AudioLang {
  if (!raw) return 'en';
  const cleaned = raw.trim().toLowerCase().replace('_', '-');
  return cleaned === 'id' || cleaned.startsWith('id-') ? 'id' : 'en';
}

export function getSavedVoiceURI(lang: AudioLang): string | null {
  try {
    return window.localStorage.getItem(`${VOICE_STORAGE_PREFIX}${lang}`);
  } catch {
    return null;
  }
}

export function saveVoiceURI(lang: AudioLang, voiceURI: string): void {
  try {
    window.localStorage.setItem(`${VOICE_STORAGE_PREFIX}${lang}`, voiceURI);
  } catch {
    // Ignore storage quota or private browsing restrictions
  }
}

/**
 * Waits for browser SpeechSynthesis voices to populate (handling async `voiceschanged`).
 */
export function loadAvailableVoices(
  synth: SpeechSynthesis,
  signal?: AbortSignal,
  timeoutMs = 1200
): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    const initial = synth.getVoices();
    if (initial && initial.length > 0) {
      resolve(initial);
      return;
    }

    if (signal?.aborted) {
      resolve([]);
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      synth.removeEventListener('voiceschanged', onVoicesChanged);
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      resolve(synth.getVoices() || []);
    };

    const onVoicesChanged = () => {
      const loaded = synth.getVoices();
      if (loaded && loaded.length > 0) {
        finish();
      }
    };

    const onAbort = () => finish();

    const timer = window.setTimeout(finish, timeoutMs);
    synth.addEventListener('voiceschanged', onVoicesChanged);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function scoreVoiceQuality(voice: SpeechSynthesisVoice, profile: LanguageSpeechProfile): number {
  const name = voice.name.toLowerCase();
  const vLang = voice.lang.toLowerCase().replace('_', '-');
  let score = 0;

  // Strongly penalize robotic formant synthesizers when neural/native voices exist
  for (const bad of LOW_QUALITY_SYNTH_PATTERNS) {
    if (name.includes(bad)) {
      score -= 120;
    }
  }

  // Exact primary locale match (e.g. id-ID or en-US)
  if (vLang === profile.primaryLocale.toLowerCase()) {
    score += 30;
  } else if (profile.lang === 'en' && (vLang === 'en-gb' || vLang === 'en-au')) {
    score += 24;
  } else if (vLang.startsWith(`${profile.lang}-`)) {
    score += 18;
  }

  // Reward natural/neural voice keywords in priority order
  profile.preferredKeywords.forEach((keyword, idx) => {
    if (name.includes(keyword)) {
      score += 45 - idx * 2;
    }
  });

  // Cloud / browser-provided neural voices typically sound much more natural than OS local fallbacks
  if (!voice.localService) {
    score += 16;
  }

  return score;
}

export interface LanguageVoiceResolution {
  voices: SpeechSynthesisVoice[];
  selected: SpeechSynthesisVoice | null;
  hasNativeLangVoice: boolean;
  usedMalayFallback: boolean;
}

/**
 * Resolves strictly language-isolated voices sorted by naturalness & accent clarity.
 * Ensures Indonesian and English articles always use distinct, language-authentic voices.
 */
export function resolveVoicesForLanguage(
  allVoices: SpeechSynthesisVoice[],
  lang: AudioLang,
  preferredVoiceURI?: string | null
): LanguageVoiceResolution {
  const profile = SPEECH_PROFILES[lang];

  const strictMatches = allVoices.filter((v) => {
    const vl = v.lang.toLowerCase().replace('_', '-');
    return vl === lang || vl.startsWith(`${lang}-`);
  });

  let candidates = strictMatches;
  const hasNativeLangVoice = strictMatches.length > 0;
  let usedMalayFallback = false;

  // For Indonesian, if OS/browser has zero id-* voices (common on minimal Linux setups),
  // check ms-MY (Bahasa Melayu) which shares phonetic vowel rules far closer than English.
  if (lang === 'id' && candidates.length === 0) {
    const malayMatches = allVoices.filter((v) => {
      const vl = v.lang.toLowerCase().replace('_', '-');
      return vl === 'ms' || vl.startsWith('ms-');
    });
    if (malayMatches.length > 0) {
      candidates = malayMatches;
      usedMalayFallback = true;
    }
  }

  const sorted = [...candidates].sort(
    (a, b) => scoreVoiceQuality(b, profile) - scoreVoiceQuality(a, profile)
  );

  let selected: SpeechSynthesisVoice | null = null;
  if (preferredVoiceURI) {
    selected = sorted.find((v) => v.voiceURI === preferredVoiceURI) ?? null;
  }
  if (!selected && sorted.length > 0) {
    selected = sorted[0];
  }

  return {
    voices: sorted,
    selected,
    hasNativeLangVoice,
    usedMalayFallback,
  };
}

/**
 * Formats verbose browser voice names into clean, scannable labels.
 * Example: "Microsoft Gadis Online (Natural) - Indonesian (Indonesia)" -> "Gadis Online (Natural) (id-ID)"
 */
export function formatVoiceLabel(voice: SpeechSynthesisVoice): string {
  const cleanedName = voice.name
    .replace(/^Microsoft\s+/i, '')
    .replace(/^Google\s+/i, '')
    .replace(/\s*-\s*(Indonesian|English|Malay).*$/i, '')
    .replace(/\s*\((Indonesia|United States|United Kingdom|Australia|Malaysia)\)\s*/gi, '')
    .trim();

  return `${cleanedName || voice.name} (${voice.lang})`;
}

/**
 * Extracts clean text from a DOM heading/paragraph/list node, stripping UI anchors
 * (such as `#` heading anchor links) before normalizing for TTS.
 */
export function extractCleanNodeText(el: HTMLElement, lang: AudioLang): string {
  const clone = el.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll(
      '.heading-anchor, [data-heading-anchor], [aria-hidden="true"], .sr-only, .footnote-ref'
    )
    .forEach((node) => node.remove());

  const raw = (clone.textContent || '').trim();
  const isHeading = /^H[1-6]$/i.test(el.tagName);
  return normalizeTextForSpeech(raw, lang, isHeading);
}

/**
 * Cleans technical prose and expands abbreviations so TTS pronounces words naturally
 * with proper cadence in both Indonesian and English.
 */
export function normalizeTextForSpeech(
  rawText: string,
  lang: AudioLang,
  isHeading = false
): string {
  let text = rawText
    // Replace raw URLs with spoken placeholder
    .replace(/https?:\/\/[^\s)]+/gi, lang === 'id' ? 'tautan' : 'link')
    // Replace technical arrows with natural pause
    .replace(/\s*(?:->|=>|→|⇒)\s*/g, ', ')
    // Convert em-dash and en-dash into comma pauses so speech breathes naturally
    .replace(/\s*[—–]\s*/g, ', ')
    // Convert word/word slashes into spoken conjunctions
    .replace(
      /\b([A-Za-zÀ-ÿ]{2,})\/([A-Za-zÀ-ÿ]{2,})\b/g,
      lang === 'id' ? '$1 atau $2' : '$1 or $2'
    )
    // Soften parentheses into comma-delimited clauses
    .replace(/\(([^()]{1,120})\)/g, ', $1, ')
    // Strip leftover markdown/code formatting symbols
    .replace(/[`*_~#|<>[\]{}]/g, ' ');

  if (lang === 'id') {
    text = text
      .replace(/\be\.g\.\s*/gi, 'misalnya, ')
      .replace(/\bi\.e\.\s*/gi, 'yaitu, ')
      .replace(/\bvs\.?\b/gi, 'versus')
      .replace(/\bdll\.?/gi, 'dan lain-lain')
      .replace(/\bdsb\.?/gi, 'dan sebagainya')
      .replace(/\bdst\.?/gi, 'dan seterusnya')
      .replace(/\bdkk\.?/gi, 'dan kawan-kawan')
      .replace(/\byg\b/gi, 'yang')
      .replace(/\bdgn\b/gi, 'dengan')
      .replace(/\butk\b/gi, 'untuk')
      .replace(/\bsbg\b/gi, 'sebagai');
  } else {
    text = text
      .replace(/\be\.g\.\s*/gi, 'for example, ')
      .replace(/\bi\.e\.\s*/gi, 'that is, ')
      .replace(/\betc\.?/gi, 'et cetera')
      .replace(/\bvs\.?\b/gi, 'versus')
      .replace(/\bw\/o\b/gi, 'without')
      .replace(/\bw\/\b/gi, 'with ');
  }

  text = text
    .replace(/\s+,/g, ',')
    .replace(/,\s*,+/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!text) return '';

  // Ensure headings end with terminal punctuation so voice pitch drops naturally
  if (isHeading && !/[.!?:;]$/.test(text)) {
    text += '.';
  }

  return text;
}

/**
 * Splits long paragraphs into sentence-level chunks (<= ~210 chars) so:
 * 1) Intonation resets naturally at sentence boundaries.
 * 2) Chromium's ~15-second long-utterance cutoff/freeze bug is completely avoided.
 */
export function splitIntoSpeechChunks(text: string, maxChunkLength = 210): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChunkLength) return [trimmed];

  const sentenceParts = trimmed.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentenceParts) {
    if (sentence.length > maxChunkLength) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      // Split overly long sentence at clause boundaries (, or ;)
      const clauses = sentence.split(/(?<=[,;:])\s+/).filter(Boolean);
      let clauseBuf = '';
      for (const clause of clauses) {
        if ((clauseBuf + ' ' + clause).trim().length <= maxChunkLength) {
          clauseBuf = (clauseBuf + ' ' + clause).trim();
        } else {
          if (clauseBuf) chunks.push(clauseBuf);
          clauseBuf = clause.trim();
        }
      }
      if (clauseBuf) chunks.push(clauseBuf);
      continue;
    }

    if ((current + ' ' + sentence).trim().length <= maxChunkLength) {
      current = (current + ' ' + sentence).trim();
    } else {
      if (current) chunks.push(current);
      current = sentence.trim();
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

/**
 * Natural human breathing pause duration between paragraphs/headings.
 */
export function getInterBlockPauseMs(tagName: string, speedMultiplier: number): number {
  const upper = tagName.toUpperCase();
  const basePause =
    upper === 'H1' || upper === 'H2' || upper === 'H3'
      ? 420
      : upper === 'LI'
        ? 190
        : 250;

  return Math.round(basePause / Math.max(0.75, speedMultiplier));
}
