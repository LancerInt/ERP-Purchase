import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';

const PLACEHOLDERS = [
  { tag: '{{company_name}}', desc: 'Your company name' },
  { tag: '{{company_address}}', desc: 'Your company address' },
  { tag: '{{rfq_number}}', desc: 'RFQ reference number' },
  { tag: '{{vendor_name}}', desc: 'Vendor / supplier name' },
  { tag: '{{vendor_email}}', desc: 'Vendor email address' },
  { tag: '{{product_table}}', desc: 'Product details table (HTML)' },
  { tag: '{{date}}', desc: 'Current date' },
  { tag: '{{notes}}', desc: 'RFQ notes / remarks' },
  { tag: '{{po_number}}', desc: 'Purchase order number' },
  { tag: '{{quote_no}}', desc: 'Sales quotation number' },
];

const inputCls = 'w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-sm focus:ring-2 focus:ring-primary-400/40 focus:border-primary-400 transition placeholder:text-slate-300';
const textareaCls = 'w-full px-2.5 py-2 border border-slate-200 rounded-lg text-sm font-mono leading-relaxed focus:ring-2 focus:ring-primary-400/40 focus:border-primary-400 transition placeholder:text-slate-300 resize-y';
const labelCls = 'block text-xs font-medium text-slate-600 mb-1';

export default function EmailTemplateForm() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = useState(false);
  const [isFetching, setIsFetching] = useState(isEdit);
  const [formData, setFormData] = useState({
    name: '',
    template_type: 'general',
    subject: '',
    body_html: '',
    pdf_header_html: '',
    pdf_body_html: '',
    pdf_footer_html: '',
    is_default: false,
  });

  useEffect(() => {
    if (!isEdit) return;
    apiClient.get(`/api/communications/templates/${id}/`)
      .then(res => {
        const t = res.data;
        setFormData({
          name: t.name || '',
          template_type: t.template_type || 'general',
          subject: t.subject || '',
          body_html: t.body_html || '',
          pdf_header_html: t.pdf_header_html || '',
          pdf_body_html: t.pdf_body_html || '',
          pdf_footer_html: t.pdf_footer_html || '',
          is_default: t.is_default || false,
        });
      })
      .catch(() => toast.error('Failed to load template'))
      .finally(() => setIsFetching(false));
  }, [id, isEdit]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      toast.error('Template name is required');
      return;
    }
    setIsLoading(true);
    try {
      const payload = { ...formData, name: formData.name.trim(), subject: formData.subject.trim() };
      if (isEdit) {
        await apiClient.put(`/api/communications/templates/${id}/`, payload);
        toast.success('Template updated successfully!');
      } else {
        await apiClient.post('/api/communications/templates/', payload);
        toast.success('Template created successfully!');
      }
      navigate('/admin/email-templates');
    } catch (error) {
      if (import.meta.env.DEV) console.error('[EmailTemplateForm] error:', error.response?.data);
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  const insertPlaceholder = (tag) => {
    navigator.clipboard?.writeText(tag).then(() => {
      toast.success(`Copied ${tag} to clipboard`);
    }).catch(() => {
      toast(`Placeholder: ${tag}`);
    });
  };

  if (isFetching) {
    return (
      <MainLayout>
        <div className="flex items-center justify-center py-24">
          <div className="w-8 h-8 border-4 border-primary-600 border-t-transparent rounded-full animate-spin"></div>
        </div>
      </MainLayout>
    );
  }

  return (
    <MainLayout>
      <PageHeader
        title={isEdit ? `Edit Template: ${formData.name}` : 'Create Email Template'}
        subtitle={isEdit ? 'Update email template details' : 'Add a new email template for RFQ communications'}
        hideCompanyFilter
        breadcrumbs={[
          { label: 'Admin' },
          { label: 'Email Templates', href: '/admin/email-templates' },
          { label: isEdit ? 'Edit' : 'Create New' },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        {/* Main Form */}
        <div className="lg:col-span-3">
          <form onSubmit={handleSubmit} className="space-y-3">

            {/* Basic Information */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/60">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Basic Information</h3>
              </div>
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>
                      Template Name <span className="text-red-500">*</span>
                    </label>
                    <input type="text" name="name" value={formData.name} onChange={handleChange}
                      required className={inputCls} placeholder="e.g., Standard RFQ Email" />
                  </div>
                  <div>
                    <label className={labelCls}>
                      Template Type <span className="text-red-500">*</span>
                    </label>
                    <select name="template_type" value={formData.template_type} onChange={handleChange}
                      required className={inputCls}>
                      <option value="general">General</option>
                      <option value="rfq">RFQ</option>
                      <option value="po">Purchase Order</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Email Subject</label>
                    <input type="text" name="subject" value={formData.subject} onChange={handleChange}
                      className={inputCls}
                      placeholder="e.g., Request for Quotation - {{rfq_number}} from {{company_name}}" />
                    <p className="mt-1.5 text-[11px] text-slate-400">
                      Use placeholders like {'{{rfq_number}}'} or {'{{company_name}}'} in the subject line.
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                  <input type="checkbox" name="is_default" checked={formData.is_default} onChange={handleChange}
                    className="w-4 h-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500" />
                  <span className="text-sm text-slate-600">Set as Default Template</span>
                </label>
              </div>
            </div>

            {/* Email Body */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/60">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Email Body</h3>
              </div>
              <div className="p-4">
                <label className={labelCls}>Email Body (HTML supported)</label>
                <textarea name="body_html" value={formData.body_html} onChange={handleChange}
                  rows={8} className={textareaCls}
                  placeholder={`<p>Dear {{vendor_name}},</p>\n<p>Please find attached our Request for Quotation {{rfq_number}}.</p>\n<p>{{product_table}}</p>\n<p>Best regards,<br/>{{company_name}}</p>`} />
              </div>
            </div>

            {/* PDF Template */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/60">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">PDF Template</h3>
              </div>
              <div className="p-4 space-y-3">
                <div>
                  <label className={labelCls}>PDF Header HTML</label>
                  <textarea name="pdf_header_html" value={formData.pdf_header_html} onChange={handleChange}
                    rows={3} className={textareaCls}
                    placeholder="<div style='text-align:center;'><h1>{{company_name}}</h1><p>{{company_address}}</p></div>" />
                </div>
                <div>
                  <label className={labelCls}>PDF Body HTML</label>
                  <textarea name="pdf_body_html" value={formData.pdf_body_html} onChange={handleChange}
                    rows={6} className={textareaCls}
                    placeholder="<h2>Request for Quotation: {{rfq_number}}</h2><p>Date: {{date}}</p><p>To: {{vendor_name}}</p>{{product_table}}" />
                </div>
                <div>
                  <label className={labelCls}>PDF Footer HTML</label>
                  <textarea name="pdf_footer_html" value={formData.pdf_footer_html} onChange={handleChange}
                    rows={2} className={textareaCls}
                    placeholder="<p style='text-align:center; font-size:10px;'>{{company_name}} | {{company_address}}</p>" />
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button type="button" onClick={() => navigate(-1)}
                className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-50 transition">
                Cancel
              </button>
              <button type="submit" disabled={isLoading}
                className="px-5 py-2 bg-primary-600 text-white rounded-lg text-xs font-medium hover:bg-primary-700 disabled:opacity-50 transition shadow-sm">
                {isLoading ? 'Saving...' : isEdit ? 'Save Changes' : 'Save Template'}
              </button>
            </div>
          </form>
        </div>

        {/* Placeholder Sidebar */}
        <div className="lg:col-span-1">
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sticky top-4">
            <h3 className="text-sm font-semibold text-slate-800 mb-1">Available Placeholders</h3>
            <p className="text-xs text-slate-400 mb-3">Click to copy, then paste into any field.</p>
            <div className="space-y-1.5">
              {PLACEHOLDERS.map(({ tag, desc }) => (
                <button key={tag} type="button" onClick={() => insertPlaceholder(tag)}
                  className="w-full text-left px-2.5 py-2 rounded-lg border border-slate-100 hover:border-primary-300 hover:bg-primary-50/60 transition group">
                  <code className="text-xs font-mono text-primary-700 group-hover:text-primary-800">{tag}</code>
                  <p className="text-[11px] text-slate-400 mt-0.5">{desc}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </MainLayout>
  );
}
