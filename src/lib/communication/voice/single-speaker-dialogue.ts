import { resolveDialogueLanguage, type DialogueLanguage, type DialogueLanguageEvidence } from './dialogue-languages';

export type DialoguePhase = 'off' | 'listening' | 'thinking' | 'speaking';
export type CompletionEvidence = 'complete' | 'incomplete' | 'unknown';
export type DialogueTurn = {
  id: number;
  text: string;
  language?: DialogueLanguageEvidence;
};
export type DialogueHistoryItem = { user: DialogueTurn; reply: string };
export type DialogueEffect =
  | { kind: 'cancel_reply'; id: number }
  | { kind: 'stop_playback'; id: number }
  | { kind: 'request_reply'; turn: DialogueTurn; history: DialogueHistoryItem[] }
  | { kind: 'play_reply'; id: number; text: string; language?: DialogueLanguage };

const MAX_TEXT = 4000;
const MAX_HISTORY = 12;

/** Session-scoped turn controller for the existing voice layer.
 * Transport supplies actual VAD/STT events and executes returned effects.
 * No recording, external calls, identity assumptions or durable persistence here.
 */
export class SingleSpeakerDialogue {
  phase: DialoguePhase = 'off';
  private active = false;
  private sequence = 0;
  private capture = 0;
  private lastEnd: number | undefined;
  private lastResult = 0;
  private completion: CompletionEvidence = 'unknown';
  private fragments = new Map<string, string>();
  private language?: DialogueLanguageEvidence;
  private turn?: DialogueTurn;
  private reply?: string;
  private history: DialogueHistoryItem[] = [];

  start(): void {
    if (this.phase !== 'off') throw new Error('dialogue_already_active');
    this.phase = 'listening';
  }

  speechStart(): { capture: number; effects: DialogueEffect[] } {
    if (this.phase === 'off') throw new Error('microphone_not_enabled');
    const effects: DialogueEffect[] = [];
    if (this.phase === 'thinking' && this.turn) {
      // User is continuing a thought. Invalidate the in-flight answer but
      // retain the pending user fragments, not the unplayed assistant reply.
      effects.push({ kind: 'cancel_reply', id: this.turn.id });
      this.turn = undefined;
    } else if (this.phase === 'speaking' && this.turn) {
      effects.push({ kind: 'stop_playback', id: this.turn.id });
      // Only fully played replies are added to trusted conversation history.
      this.clearTurn();
    }
    this.phase = 'listening';
    this.active = true;
    this.lastEnd = undefined;
    this.completion = 'unknown';
    return { capture: ++this.capture, effects };
  }

  speechEnd(capture: number, now: number): void {
    if (this.phase !== 'listening' || capture !== this.capture || !this.active || !Number.isFinite(now)) return;
    this.active = false;
    this.lastEnd = now;
  }

  finalTranscript(input: {
    capture: number; segmentId: string; text: string; now: number;
    completion: CompletionEvidence; providerLanguage?: unknown; languageConfidence?: number;
    explicitLanguage?: DialogueLanguage;
  }): boolean {
    if (this.phase !== 'listening' || !this.capture || input.capture !== this.capture ||
        !Number.isFinite(input.now) || !input.segmentId || input.segmentId.length > 128) return false;
    const text = input.text.trim();
    if (!text || this.fragments.has(input.segmentId)) return false;
    const previousLength = [...this.fragments.values()].join(' ').length;
    if (previousLength + text.length + 1 > MAX_TEXT || this.fragments.size >= 64) return false;
    this.fragments.set(input.segmentId, text);
    this.lastResult = input.now;
    this.completion = input.completion;
    this.language = resolveDialogueLanguage({
      providerLanguage: input.providerLanguage, confidence: input.languageConfidence,
      explicitLanguage: input.explicitLanguage,
    });
    return true;
  }

  /** Conservative pause policy. Unknown completion gets a longer pause;
   * explicit incompleteness never auto-submits. Manual finish remains available.
   */
  poll(now: number): DialogueEffect[] {
    if (this.phase !== 'listening' || this.active || this.lastEnd === undefined ||
        this.completion === 'incomplete' || !Number.isFinite(now)) return [];
    const delay = this.completion === 'complete' ? 1800 : 3500;
    if (now - Math.max(this.lastEnd, this.lastResult) < delay) return [];
    return this.finish();
  }

  finish(): DialogueEffect[] {
    if (this.phase !== 'listening' || this.active || !this.fragments.size) return [];
    const text = [...this.fragments.values()].join(' ');
    this.turn = { id: ++this.sequence, text, ...(this.language ? { language: { ...this.language } } : {}) };
    this.phase = 'thinking';
    return [{ kind: 'request_reply', turn: structuredClone(this.turn), history: structuredClone(this.history) }];
  }

  acceptReply(id: number, text: string): DialogueEffect[] {
    if (this.phase !== 'thinking' || this.turn?.id !== id) return [];
    const clean = text.trim();
    if (!clean || clean.length > MAX_TEXT) {
      this.turn = undefined;
      this.phase = 'listening';
      this.lastEnd = undefined;
      return [];
    }
    this.reply = clean;
    this.phase = 'speaking';
    return [{ kind: 'play_reply', id, text: clean, language: this.turn.language?.language }];
  }

  playbackFinished(id: number, delivered: boolean): void {
    if (this.phase !== 'speaking' || this.turn?.id !== id) return;
    if (delivered && this.reply) {
      this.history.push({ user: structuredClone(this.turn), reply: this.reply });
      this.history = this.history.slice(-MAX_HISTORY);
    }
    this.clearTurn();
    this.phase = 'listening';
  }

  stop(): DialogueEffect[] {
    const effects: DialogueEffect[] = [];
    if (this.turn && this.phase === 'thinking') effects.push({ kind: 'cancel_reply', id: this.turn.id });
    if (this.turn && this.phase === 'speaking') effects.push({ kind: 'stop_playback', id: this.turn.id });
    this.clearTurn();
    this.history = [];
    this.phase = 'off';
    return effects;
  }

  private clearTurn(): void {
    this.active = false;
    this.capture++;
    this.lastEnd = undefined;
    this.lastResult = 0;
    this.completion = 'unknown';
    this.fragments.clear();
    this.language = undefined;
    this.turn = undefined;
    this.reply = undefined;
  }
}
