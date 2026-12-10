import { normalizeDialogueLanguage, type DialogueLanguage } from './dialogue-languages';

export const UNSUPPORTED_GUEST_LANGUAGE_REPLY = 'Thank you for your message. Our support is currently available in Russian and English. Could you please repeat your request in either language?';

// Conservative local evidence, not general-purpose language identification.
// A UI locale is not proof of the language in which a guest is speaking.
export function detectProductTranscriptLanguage(text:string, reported?:unknown):DialogueLanguage|undefined {
  const known=normalizeDialogueLanguage(reported);
  if(known)return known;
  if(typeof reported==='string'&&reported.trim())return undefined;
  if (/[ієїґўқғңөұүһәҷҳ]/iu.test(text) || /[\p{L}]/u.test(text.replace(/[A-Za-zА-Яа-яЁё]/gu,''))) return undefined;
  const ru=/(?:здравствуйте|привет|спасибо|пожалуйста|выезд|заезд|сколько|где|когда|можно|нужно|подскаж|парков|брон|двер|помог|оплат|ключ|не\s+работ|добрый|уборк|полом|срочно|войти|попасть|замок|код|мусор|кроват|интернет|адрес|тих|залог)/iu.test(text);
  const en=/\b(?:hello|hi|please|thanks|thank|what|where|when|how|can|could|checkout|check-out|check-in|parking|booking|help|need|is|are|the|my|your|wifi|door|lock|key|refund|cancel|yes|no|okay|broken|cleaning|room|address|deposit|urgent)\b/iu.test(text);
  // Shared terms alone are ambiguous when mixed with foreign-language words.
  const foreign=/\b(?:bonjour|bonsoir|merci|salut|heure|quelle|quel|est|vous|pourriez|hola|gracias|donde|cuando|quiero|puedo|necesito|buenos|hallo|danke|bitte|wann|wo|ich|wie|ciao|grazie|dove|quando|ola|obrigado|dzie[nń]|prosze|czy|gdzie|merhaba|tesekkur|nerede)\b/iu.test(text);
  if(foreign)return undefined;
  if(ru&&!en)return 'ru';
  if(en&&!ru&&!/[А-Яа-яЁё]/u.test(text))return 'en';
  return undefined;
}

/** Provider evidence is authoritative. A missing language tag, unlike an explicit
 * unsupported indication, permits conservative local transcript detection. */
export function resolveSupportedProductLanguage(result:{text:string;language?:DialogueLanguage;unsupportedLanguage?:boolean}):'ru'|'en'|undefined {
  if(result.unsupportedLanguage)return undefined;
  const detected=result.language??detectProductTranscriptLanguage(result.text);
  return detected==='ru'||detected==='en'?detected:undefined;
}
