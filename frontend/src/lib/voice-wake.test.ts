import { describe, expect, it } from 'vitest';
import { parseVoiceUtterance } from './voice-wake';

describe('parseVoiceUtterance while idle', () => {
  it('ignores empty and unrelated speech', () => {
    expect(parseVoiceUtterance('', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('   ', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('what is the weather', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('voicebox settings', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('tell me about aevora', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('stop', false)).toEqual({ type: 'ignore' });
  });

  it('wakes automatically when its name is spoken', () => {
    for (const phrase of [
      'AEVORA',
      'Aevora!',
      'Hey AEVORA',
      'hey, AEVORA',
      'OK AEVORA',
      'okay, aevora',
      'Hi Aevora',
      'Aevora voice mode on',
      'Avora',
      'hey Avora',
      'Evora',
      'A Vora',
    ]) {
      expect(parseVoiceUtterance(phrase, false), phrase).toEqual({ type: 'wake' });
    }
  });

  it('wakes on its name and runs a command in the same breath', () => {
    expect(parseVoiceUtterance('AEVORA, what is the weather?', false)).toEqual({
      type: 'command',
      text: 'what is the weather',
    });
    expect(parseVoiceUtterance('Hey AEVORA summarize this article', false)).toEqual({
      type: 'command',
      text: 'summarize this article',
    });
    expect(parseVoiceUtterance('Aevora, open my notes', false)).toEqual({
      type: 'command',
      text: 'open my notes',
    });
  });

  it('wakes on "voice" and polite variants', () => {
    for (const phrase of [
      'voice',
      'Voice!',
      'voice mode',
      'hey voice',
      'ok voice',
      'okay, voice',
      'voice mode on',
      'turn on voice mode',
    ]) {
      expect(parseVoiceUtterance(phrase, false), phrase).toEqual({ type: 'wake' });
    }
  });

  it('wakes and runs a command spoken in the same breath', () => {
    expect(parseVoiceUtterance('voice, what is the weather?', false)).toEqual({
      type: 'command',
      text: 'what is the weather',
    });
    expect(parseVoiceUtterance('Voice summarize this article', false)).toEqual({
      type: 'command',
      text: 'summarize this article',
    });
    expect(parseVoiceUtterance('Hey voice, open my notes', false)).toEqual({
      type: 'command',
      text: 'open my notes',
    });
  });

  it('does not wake on stop phrases', () => {
    expect(parseVoiceUtterance('voice off', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('voice stop', false)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('voice mode off', false)).toEqual({ type: 'ignore' });
  });
});

describe('parseVoiceUtterance while active', () => {
  it('treats normal speech as a command', () => {
    expect(parseVoiceUtterance('what is the weather', true)).toEqual({
      type: 'command',
      text: 'what is the weather',
    });
    expect(parseVoiceUtterance('summarize my inbox', true)).toEqual({
      type: 'command',
      text: 'summarize my inbox',
    });
  });

  it('stops on standalone stop phrases only', () => {
    for (const phrase of [
      'stop',
      'Stop.',
      'stop listening',
      'stop voice mode',
      'voice stop',
      'voice off',
      'turn off voice mode',
      'stand by',
      'quiet',
    ]) {
      expect(parseVoiceUtterance(phrase, true), phrase).toEqual({ type: 'stop' });
    }
    expect(parseVoiceUtterance('stop the timer', true)).toEqual({
      type: 'command',
      text: 'stop the timer',
    });
    expect(parseVoiceUtterance("don't stop believing", true)).toEqual({
      type: 'command',
      text: "don't stop believing",
    });
  });

  it('accepts the wake word in front of a stop or command', () => {
    expect(parseVoiceUtterance('AEVORA, stop', true)).toEqual({ type: 'stop' });
    expect(parseVoiceUtterance('Hey AEVORA, stop listening', true)).toEqual({ type: 'stop' });
    expect(parseVoiceUtterance('AEVORA, what time is it', true)).toEqual({
      type: 'command',
      text: 'what time is it',
    });
    expect(parseVoiceUtterance('AEVORA', true)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('Hey AEVORA', true)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('AEVORA voice mode on', true)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('voice, stop', true)).toEqual({ type: 'stop' });
    expect(parseVoiceUtterance('voice, what time is it', true)).toEqual({
      type: 'command',
      text: 'what time is it',
    });
    expect(parseVoiceUtterance('voice', true)).toEqual({ type: 'ignore' });
    expect(parseVoiceUtterance('voice mode on', true)).toEqual({ type: 'ignore' });
  });

  it('does not strip a name mentioned later in an active command', () => {
    expect(parseVoiceUtterance('tell me about aevora', true)).toEqual({
      type: 'command',
      text: 'tell me about aevora',
    });
  });
});
