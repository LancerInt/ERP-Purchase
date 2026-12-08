import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import useDocumentTitle, { formatDocumentTitle, APP_NAME } from './useDocumentTitle.js';

describe('useDocumentTitle', () => {
  it('formats "<page> · Lancer ERP" and falls back to the app name', () => {
    expect(formatDocumentTitle('Purchase Requests')).toBe('Purchase Requests · Lancer ERP');
    expect(formatDocumentTitle('  Stock  ')).toBe('Stock · Lancer ERP');
    expect(formatDocumentTitle('')).toBe(APP_NAME);
    expect(formatDocumentTitle(undefined)).toBe(APP_NAME);
    expect(formatDocumentTitle({ not: 'a string' })).toBe(APP_NAME);
  });

  it('sets document.title and follows changes', () => {
    const { rerender } = renderHook(({ t }) => useDocumentTitle(t), { initialProps: { t: 'Outbox' } });
    expect(document.title).toBe('Outbox · Lancer ERP');
    rerender({ t: 'Notifications' });
    expect(document.title).toBe('Notifications · Lancer ERP');
  });
});
