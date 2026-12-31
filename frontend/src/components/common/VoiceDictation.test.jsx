import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

vi.mock('../../utils/api.js', () => ({ default: { post: vi.fn() } }));
vi.mock('react-hot-toast', () => {
  const toast = vi.fn();
  toast.error = vi.fn();
  toast.success = vi.fn();
  return { default: toast };
});
import apiClient from '../../utils/api.js';
import toast from 'react-hot-toast';
import VoiceDictation, { STOCK_LANGUAGES } from './VoiceDictation.jsx';

// A fake browser speech engine we can drive from the test.
let last;
class FakeRecognition {
  constructor() { last = this; this.started = false; }
  start() { this.started = true; }
  stop() { this.stopped = true; }
  say(text, isFinal) {
    this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
  }
  end() { this.onend?.(); }
}

describe('VoiceDictation (voice typing)', () => {
  beforeEach(() => {
    window.webkitSpeechRecognition = FakeRecognition;
    apiClient.post.mockReset();
    toast.mockReset();
    toast.error.mockReset();
  });
  afterEach(() => { delete window.webkitSpeechRecognition; });

  it('stock screens offer only English and Tamil', () => {
    expect(STOCK_LANGUAGES.map((l) => l.name)).toEqual(['English', 'Tamil']);
  });

  it('keeps the last words when stop is tapped before they are final', async () => {
    apiClient.post.mockResolvedValue({ data: { status: 'success', translated_text: 'cracked while unloading' } });
    const onText = vi.fn();
    render(<VoiceDictation lang="ta-IN" onText={onText} title="Say the reason" />);
    fireEvent.click(screen.getByRole('button', { name: 'Say the reason' }));
    act(() => last.say('இறக்கும்போது உடைந்தது', false));       // not final yet
    fireEvent.click(screen.getByRole('button', { name: 'Stop voice typing' }));
    act(() => last.end());                                      // browser ends the session
    await waitFor(() => expect(onText).toHaveBeenCalledWith('cracked while unloading'));
    expect(apiClient.post).toHaveBeenCalledWith('/api/purchase/speech/translate/',
      { text: 'இறக்கும்போது உடைந்தது', source_language: 'Tamil' });
  });

  it('single mode stops by itself after one phrase (quantity)', async () => {
    apiClient.post.mockResolvedValue({ data: { status: 'success', translated_text: '200' } });
    const onText = vi.fn();
    render(<VoiceDictation single lang="en-IN" onText={onText} title="Say the quantity" />);
    fireEvent.click(screen.getByRole('button', { name: 'Say the quantity' }));
    expect(last.continuous).toBe(false);
    act(() => { last.say('200', true); last.end(); });          // no second tap needed
    await waitFor(() => expect(onText).toHaveBeenCalledWith('200'));
  });

  it('says "didn\'t catch that" instead of doing nothing on silence', async () => {
    const onText = vi.fn();
    render(<VoiceDictation lang="en-IN" onText={onText} title="Say a note" />);
    fireEvent.click(screen.getByRole('button', { name: 'Say a note' }));
    act(() => last.end());
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(onText).not.toHaveBeenCalled();
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it('still types the words as spoken when translation is unavailable', async () => {
    apiClient.post.mockRejectedValue(new Error('offline'));
    const onText = vi.fn();
    render(<VoiceDictation lang="en-IN" onText={onText} title="Say a note" />);
    fireEvent.click(screen.getByRole('button', { name: 'Say a note' }));
    act(() => { last.say('line two', true); last.end(); });
    await waitFor(() => expect(onText).toHaveBeenCalledWith('line two'));
  });

  it('explains a blocked microphone', async () => {
    render(<VoiceDictation lang="en-IN" onText={vi.fn()} title="Say a note" />);
    fireEvent.click(screen.getByRole('button', { name: 'Say a note' }));
    act(() => { last.onerror({ error: 'not-allowed' }); last.end(); });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Microphone is blocked'), expect.anything()));
  });
});
