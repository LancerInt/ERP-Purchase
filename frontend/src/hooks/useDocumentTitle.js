/**
 * Browser-tab title per page: "Purchase Requests · Lancer ERP".
 *
 * Every page that renders PageHeader gets this for free; pages without one
 * (sign-in, notifications) call it directly. With a dozen ERP tabs open the
 * generic "Lancer ERP" made them indistinguishable.
 */
import { useEffect } from 'react';

export const APP_NAME = 'Lancer ERP';

export function formatDocumentTitle(title) {
  const text = (typeof title === 'string' || typeof title === 'number') ? String(title).trim() : '';
  return text ? `${text} · ${APP_NAME}` : APP_NAME;
}

export default function useDocumentTitle(title) {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = formatDocumentTitle(title);
  }, [title]);
}
