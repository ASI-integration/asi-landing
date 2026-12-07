/** Target languages for the voice dialogue, not a provider availability claim. */
export const DIALOGUE_LANGUAGES = {
  ru: { locale: 'ru-RU', label: 'Русский', providerNames: ['russian'] },
  en: { locale: 'en-US', label: 'Английский', providerNames: ['english'] },
  zh: { locale: 'zh-CN', label: 'Китайский (мандаринский)', providerNames: ['chinese', 'mandarin', 'mandarin chinese'] },
  ar: { locale: 'ar', label: 'Арабский', providerNames: ['arabic'] },
  be: { locale: 'be-BY', label: 'Белорусский', providerNames: ['belarusian', 'byelorussian'] },
  kk: { locale: 'kk-KZ', label: 'Казахский', providerNames: ['kazakh'] },
  uz: { locale: 'uz-UZ', label: 'Узбекский', providerNames: ['uzbek'] },
  ky: { locale: 'ky-KG', label: 'Кыргызский', providerNames: ['kyrgyz', 'kirghiz'] },
  tg: { locale: 'tg-TJ', label: 'Таджикский', providerNames: ['tajik', 'tadjik'] },
  tk: { locale: 'tk-TM', label: 'Туркменский', providerNames: ['turkmen'] },
  hy: { locale: 'hy-AM', label: 'Армянский', providerNames: ['armenian'] },
  az: { locale: 'az-AZ', label: 'Азербайджанский', providerNames: ['azerbaijani', 'azeri'] },
} as const;

export type DialogueLanguage = keyof typeof DIALOGUE_LANGUAGES;
export type DialogueLanguageEvidence = { language: DialogueLanguage; source: 'provider' | 'explicit'; confidence?: number };

/** A provider may emit ISO codes, BCP47 locale tags or language names.
 * Never equate Cyrillic with Russian or infer the language of arbitrary Latin text.
 */
export function normalizeDialogueLanguage(value: unknown): DialogueLanguage | undefined {
  if (typeof value !== 'string') return undefined;
  const raw = value.trim().toLowerCase().replace(/_/g, '-');
  if (raw === 'cmn' || /^cmn-(?:hans|cn)(?:-cn)?$/.test(raw)) return 'zh';
  if (/^[a-z]{2}(?:-[a-z]{4})?(?:-[a-z]{2})?$/.test(raw)) {
    const base = raw.split('-')[0];
    if (Object.prototype.hasOwnProperty.call(DIALOGUE_LANGUAGES, base)) return base as DialogueLanguage;
  }
  for (const [code, entry] of Object.entries(DIALOGUE_LANGUAGES)) {
    if ((entry.providerNames as readonly string[]).includes(raw)) return code as DialogueLanguage;
  }
  return undefined;
}

export function resolveDialogueLanguage(input: {
  providerLanguage?: unknown; confidence?: number; explicitLanguage?: DialogueLanguage;
}): DialogueLanguageEvidence | undefined {
  const language = normalizeDialogueLanguage(input.providerLanguage);
  const c = input.confidence;
  if (language && (c === undefined || (Number.isFinite(c) && c >= 0.75 && c <= 1))) {
    return { language, source: 'provider', ...(c === undefined ? {} : { confidence: c }) };
  }
  if (input.explicitLanguage && normalizeDialogueLanguage(input.explicitLanguage) === input.explicitLanguage) {
    return { language: input.explicitLanguage, source: 'explicit' };
  }
  return undefined;
}

export function dialogueLanguageInstruction(language: DialogueLanguage): string {
  return 'Reply in ' + DIALOGUE_LANGUAGES[language].label +
    ' (' + language + '). Preserve conversation context. Do not invent facts; follow the existing guest safety and access policy.';
}
