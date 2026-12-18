import { useState, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';

/**
 * Form validation with inline red highlights, error messages, and scroll-to-first-error.
 *
 * Two usage patterns:
 *
 * === Pattern A: Drop-in alongside existing toast.error() calls ===
 *   const v = useValidation();
 *
 *   // In handleSubmit:
 *   v.clearAll();
 *   if (!form.vendor) { toast.error('Vendor is required'); v.highlight('vendor', 'Vendor is required'); return; }
 *
 *   // On each field wrapper — just add data-field:
 *   <div data-field="vendor">
 *     <CustomSelect className={`${inputClass} ${v.fieldClass('vendor')}`} onChange={e => { v.clearError('vendor'); ... }} />
 *     {v.errorMsg('vendor')}
 *   </div>
 *
 * === Pattern B: Batch validate ===
 *   if (v.validate({
 *     vendor: !form.vendor && 'Vendor is required',
 *     date: !form.date && 'Date is required',
 *   })) return;
 */
export default function useValidation() {
  const [errors, setErrors] = useState({});
  const errorsRef = useRef({});

  const setError = useCallback((name, message) => {
    const msg = message || 'This field is required';
    setErrors(prev => {
      const next = { ...prev, [name]: msg };
      errorsRef.current = next;
      return next;
    });
  }, []);

  const clearError = useCallback((name) => {
    setErrors(prev => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      errorsRef.current = next;
      return next;
    });
  }, []);

  const clearAll = useCallback(() => {
    setErrors({});
    errorsRef.current = {};
  }, []);

  const _scrollTo = (name) => {
    setTimeout(() => {
      const el = document.querySelector(`[data-field="${name}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = el.querySelector('input, select, textarea');
        if (input) setTimeout(() => input.focus(), 400);
      }
    }, 50);
  };

  /** Set error on one field + scroll to it. Use alongside toast.error(). */
  const highlight = useCallback((name, message) => {
    const msg = message || 'This field is required';
    setErrors(prev => {
      const next = { ...prev, [name]: msg };
      errorsRef.current = next;
      return next;
    });
    _scrollTo(name);
  }, []);

  /** Batch validate. Returns true if any errors found. Shows toast + scrolls to first. */
  const validate = useCallback((checks) => {
    errorsRef.current = {};
    const next = {};
    for (const [name, message] of Object.entries(checks)) {
      if (message) next[name] = message;
    }
    errorsRef.current = next;
    setErrors(next);
    if (Object.keys(next).length > 0) {
      const firstKey = Object.keys(next)[0];
      toast.error(next[firstKey]);
      _scrollTo(firstKey);
      return true;
    }
    return false;
  }, []);

  /** Returns extra classes for a field — red border + bg when errored. */
  const fieldClass = useCallback((name) => {
    return errors[name] ? 'ring-1 ring-red-400 border-red-400 bg-red-50' : '';
  }, [errors]);

  /** Returns error message JSX below a field, or null. */
  const errorMsg = useCallback((name) => {
    if (!errors[name]) return null;
    return (
      <p className="mt-0.5 text-[11px] font-medium text-red-600">{errors[name]}</p>
    );
  }, [errors]);

  return {
    errors,
    setError,
    clearError,
    clearAll,
    highlight,
    validate,
    fieldClass,
    errorMsg,
  };
}
