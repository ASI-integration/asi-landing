import { describe, expect, it } from 'vitest';
import { SingleSpeakerDialogue } from '../single-speaker-dialogue';
import { DIALOGUE_LANGUAGES, normalizeDialogueLanguage, resolveDialogueLanguage, dialogueLanguageInstruction } from '../dialogue-languages';

function segment(d: SingleSpeakerDialogue, text = 'Здравствуйте', completion: 'complete'|'incomplete'|'unknown' = 'complete', language = 'ru', now = 1000) {
  const { capture } = d.speechStart();
  d.speechEnd(capture, now);
  expect(d.finalTranscript({ capture, segmentId: String(capture), text, now, completion, providerLanguage: language })).toBe(true);
  return capture;
}

describe('voice dialogue language contract', () => {
  it('has exactly the twelve requested languages and normalized locales', () => {
    expect(Object.keys(DIALOGUE_LANGUAGES)).toEqual(['ru','en','zh','ar','be','kk','uz','ky','tg','tk','hy','az']);
    for (const [code, item] of Object.entries(DIALOGUE_LANGUAGES)) {
      expect(normalizeDialogueLanguage(item.locale)).toBe(code);
      expect(normalizeDialogueLanguage(item.providerNames[0])).toBe(code);
    }
    expect(normalizeDialogueLanguage('cmn-Hans-CN')).toBe('zh');
    expect(normalizeDialogueLanguage('az_Latn_AZ')).toBe('az');
    expect(normalizeDialogueLanguage('yue')).toBeUndefined();
  });
  it('does not fabricate language from script or unsupported values', () => {
    for (const text of ['Привет','Сәлем','Salom','unknown','fr-FR','__proto__',null]) {
      expect(normalizeDialogueLanguage(text)).toBeUndefined();
    }
    expect(resolveDialogueLanguage({providerLanguage:'kk', confidence:0.3})).toBeUndefined();
    expect(resolveDialogueLanguage({providerLanguage:'kk', confidence:NaN})).toBeUndefined();
    expect(resolveDialogueLanguage({providerLanguage:'en', confidence:0.95,explicitLanguage:'ru'})).toEqual({language:'en',source:'provider',confidence:0.95});
    expect(dialogueLanguageInstruction('az')).toContain('Азербайджанский');
  });
});
describe('single speaker dialogue turn control', () => {
  it('requires explicit start, never submits during active speech', () => {
    const d = new SingleSpeakerDialogue();
    expect(()=>d.speechStart()).toThrow('microphone_not_enabled');
    d.start();
    const {capture} = d.speechStart();
    expect(d.finalTranscript({capture,segmentId:'1',text:'Hi',now:1,completion:'complete'})).toBe(true);
    expect(d.poll(9000)).toEqual([]);
    expect(d.finish()).toEqual([]);
  });
  it('joins fragments across pauses and waits for completed speech', () => {
    const d = new SingleSpeakerDialogue(); d.start();
    segment(d,'Я хотел бы','incomplete','ru',1000);
    expect(d.poll(10000)).toEqual([]);
    segment(d,'заселиться завтра','complete','ru',11000);
    expect(d.poll(12799)).toEqual([]);
    expect(d.poll(12800)).toMatchObject([{kind:'request_reply',turn:{text:'Я хотел бы заселиться завтра',language:{language:'ru'}}}]);
    expect(d.poll(14000)).toEqual([]);
  });
  it('allows longer thinking pauses when completion is unknown', () => {
    const d = new SingleSpeakerDialogue(); d.start();
    segment(d,'Well, I think','unknown','en');
    expect(d.poll(4499)).toEqual([]);
    expect(d.poll(4500)).toHaveLength(1);
  });
  it('ignores repeated final fragments and stale captures', () => {
    const d = new SingleSpeakerDialogue(); d.start();
    const cap=segment(d);
    expect(d.finalTranscript({capture:cap,segmentId:String(cap),text:'duplicate',now:1200,completion:'complete'})).toBe(false);
    d.speechStart();
    expect(d.finalTranscript({capture:cap,segmentId:'late',text:'late',now:1300,completion:'complete'})).toBe(false);
  });
  it('cancels a premature answer if user resumes and ignores stale result', () => {
    const d = new SingleSpeakerDialogue(); d.start();
    segment(d,'Мне нужна квартира');
    const e=d.poll(2800)[0]; if(e.kind!=='request_reply')throw Error('wrong effect');
    const resume=d.speechStart();
    expect(resume.effects).toEqual([{kind:'cancel_reply',id:e.turn.id}]);
    expect(d.acceptReply(e.turn.id,'старый ответ')).toEqual([]);
    d.speechEnd(resume.capture,4000);
    d.finalTranscript({capture:resume.capture,segmentId:'next',text:'на три дня',now:4000,completion:'complete',providerLanguage:'ru'});
    expect(d.poll(5800)).toMatchObject([{kind:'request_reply',turn:{text:'Мне нужна квартира на три дня'}}]);
  });
  it('stops playback on speech and rejects callbacks from interrupted answer', () => {
    const d = new SingleSpeakerDialogue(); d.start(); segment(d);
    const e=d.poll(2800)[0]; if(e.kind!=='request_reply')throw Error('wrong effect');
    expect(d.acceptReply(e.turn.id,'Здравствуйте')).toMatchObject([{kind:'play_reply',language:'ru'}]);
    expect(d.speechStart().effects).toEqual([{kind:'stop_playback',id:e.turn.id}]);
    d.playbackFinished(e.turn.id,true);
    expect(d.phase).toBe('listening');
  });
  it('retains context when changing language; clears context when stopped', () => {
    const d = new SingleSpeakerDialogue(); d.start(); segment(d,'Нужна квартира','complete','ru');
    const e=d.poll(2800)[0]; if(e.kind!=='request_reply')throw Error('wrong effect');
    d.acceptReply(e.turn.id,'На какие даты?');d.playbackFinished(e.turn.id,true);
    segment(d,'For tomorrow','complete','en',6000);
    expect(d.poll(7800)).toMatchObject([{kind:'request_reply',turn:{language:{language:'en'}},history:[{user:{text:'Нужна квартира'},reply:'На какие даты?'}]}]);
    expect(d.stop()).toMatchObject([{kind:'cancel_reply'}]);
    d.start();segment(d,'Hello','complete','en',9000);
    expect(d.poll(10800)).toMatchObject([{kind:'request_reply',history:[]}]);
  });
  it('does not invent a language when provider has none', () => {
    const d = new SingleSpeakerDialogue(); d.start(); segment(d,'Сәлем','complete','unknown');
    expect(d.poll(2800)).toMatchObject([{kind:'request_reply',turn:{text:'Сәлем'}}]);
  });
  it('manual finish works for an incomplete turn after speech end', () => {
    const d = new SingleSpeakerDialogue(); d.start(); segment(d,'Эмм','incomplete');
    expect(d.finish()).toMatchObject([{kind:'request_reply',turn:{text:'Эмм'}}]);
  });
});
