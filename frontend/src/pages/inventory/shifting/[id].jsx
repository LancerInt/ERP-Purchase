import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import StatusBadge from '../../../components/common/StatusBadge';
import { ArrowLeft, CheckCircle, XCircle, Send, PackageCheck, Camera, Bot, ShieldCheck } from 'lucide-react';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import usePermissions from '../../../hooks/usePermissions.js';
import useFieldPermissions from '../../../hooks/useFieldPermissions.js';
import { confirm } from '@/components/common/confirm';
import { formatDate } from '@/utils/formatters';
import useGeoLocation from '../../../hooks/useGeoLocation.js';

const fmtDate = (v) => v ? formatDate(v) : '-';
const fmtDateTime = (v) => v ? new Date(v).toLocaleString('en-IN') : '-';
const mediaUrl = (u) => { if (!u) return ''; try { return new URL(u).pathname; } catch { return u; } };
const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

const REASON_LABELS = {
  DAMAGE: 'Damage',
  SPACE_OPTIMISATION: 'Space Optimisation',
  AUDIT: 'Audit',
  PRODUCTION: 'Production',
  OTHER: 'Other',
};

export default function WarehouseShiftingDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { isHidden } = useFieldPermissions('Shifting');
  const [shifting, setShifting] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isWorking, setIsWorking] = useState(false);
  const [sendPhotoPreview, setSendPhotoPreview] = useState(null);
  const [receivePhotoPreview, setReceivePhotoPreview] = useState(null);
  const [manualRemarks, setManualRemarks] = useState('');
  const sendFileRef = useRef(null);
  const receiveFileRef = useRef(null);
  const { getLocation } = useGeoLocation();
  const [locStatus, setLocStatus] = useState('checking');
  const [userCoords, setUserCoords] = useState(null);
  const canApprove = can('Shifting', 'approve');

  const reload = () => apiClient.get(`/api/inventory/shifting/${id}/`).then((res) => setShifting(res.data));

  useEffect(() => {
    apiClient.get(`/api/inventory/shifting/${id}/`)
      .then((res) => setShifting(res.data))
      .catch((err) => { if (err.response?.status !== 404) toast.error(getApiErrorMessage(err)); })
      .finally(() => setIsLoading(false));
  }, [id]);

  useEffect(() => {
    if (!shifting || (shifting.status !== 'APPROVED' && shifting.status !== 'SENT')) return;
    getLocation()
      .then((c) => { setUserCoords(c); setLocStatus('granted'); })
      .catch(() => setLocStatus('denied'));
  }, [shifting?.status]);

  const handleApprove = async () => {
    if (!(await confirm({ message: `Approve ${shifting.shifting_no}? This will move stock OUT of ${shifting.from_godown_name} and IN to ${shifting.to_godown_name} within ${shifting.warehouse_name}.`, isDangerous: true }))) return;
    setIsWorking(true);
    try {
      await apiClient.post(`/api/inventory/shifting/${id}/approve/`);
      toast.success(`${shifting.shifting_no} approved`);
      await reload();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsWorking(false);
    }
  };

  const onFileSelect = (e, setPreview) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => setPreview(ev.target.result);
      reader.readAsDataURL(file);
    }
  };

  const handleSend = async () => {
    const file = sendFileRef.current?.files?.[0];
    if (!file) { toast.error('Please select a dispatch photo'); return; }
    if (!(await confirm({ message: `Send ${shifting.shifting_no}? This will mark it as dispatched from ${shifting.from_godown_name}.`, isDangerous: true }))) return;
    setIsWorking(true);
    try {
      const coords = userCoords || await getLocation().catch(() => null);
      const fd = new FormData();
      fd.append('photo', file);
      if (coords) { fd.append('user_latitude', coords.user_latitude); fd.append('user_longitude', coords.user_longitude); }
      await apiClient.post(`/api/inventory/shifting/${id}/send/`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast.success('Shifting sent');
      setSendPhotoPreview(null);
      await reload();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsWorking(false);
    }
  };

  const handleReceive = async () => {
    const file = receiveFileRef.current?.files?.[0];
    if (!file) { toast.error('Please select an arrival photo'); return; }
    if (!(await confirm({ message: `Receive ${shifting.shifting_no}? This will mark it as received at ${shifting.to_godown_name}.`, isDangerous: true }))) return;
    setIsWorking(true);
    try {
      const coords = userCoords || await getLocation().catch(() => null);
      const fd = new FormData();
      fd.append('photo', file);
      if (coords) { fd.append('user_latitude', coords.user_latitude); fd.append('user_longitude', coords.user_longitude); }
      await apiClient.post(`/api/inventory/shifting/${id}/receive/`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast.success('Shifting received');
      setReceivePhotoPreview(null);
      await reload();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsWorking(false);
    }
  };

  const handleAiVerify = async () => {
    if (!(await confirm({ message: 'Run AI photo matching? This will compare dispatch and arrival lorry photos.', isDangerous: false }))) return;
    setIsWorking(true);
    try {
      await apiClient.post(`/api/inventory/shifting/${id}/ai-verify/`);
      toast.success('AI verification complete');
      await reload();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsWorking(false);
    }
  };

  const handleManualVerify = async (action) => {
    const label = action === 'APPROVED' ? 'Approve' : 'Reject';
    if (!(await confirm({ message: `${label} this shifting? ${action === 'APPROVED' ? 'This will close the shifting.' : ''}`, isDangerous: action === 'REJECTED' }))) return;
    setIsWorking(true);
    try {
      await apiClient.post(`/api/inventory/shifting/${id}/manual-verify/`, { action, remarks: manualRemarks });
      toast.success(action === 'APPROVED' ? 'Shifting approved and closed' : 'Shifting rejected');
      setManualRemarks('');
      await reload();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsWorking(false);
    }
  };

  if (isLoading) {
    return (
      <MainLayout>
        <div className="flex justify-center py-20">
          <div className="animate-spin h-8 w-8 border-4 border-primary-500 border-t-transparent rounded-full" />
        </div>
      </MainLayout>
    );
  }

  if (!shifting) {
    return (
      <MainLayout>
        <div className="text-center py-20">
          <p className="text-red-500 mb-3">Shifting not found.</p>
          <button onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate('/inventory/shifting')} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200">
            <ArrowLeft size={15} /> Back to Shifting
          </button>
        </div>
      </MainLayout>
    );
  }

  const Field = ({ label, value }) => (
    <div>
      <p className="text-xs uppercase tracking-wide text-slate-500 font-medium">{label}</p>
      <p className="text-slate-900 font-medium mt-1">{value || '-'}</p>
    </div>
  );

  const isDraft = shifting.status === 'DRAFT' || shifting.status === 'PENDING_APPROVAL';

  return (
    <MainLayout>
      <div className="text-sm text-slate-500 mb-3">
        <button onClick={() => navigate('/inventory/shifting')} className="hover:text-slate-700">Inventory</button>
        <span className="mx-2">/</span>
        <button onClick={() => navigate('/inventory/shifting')} className="hover:text-slate-700">Shifting</button>
        <span className="mx-2">/</span>
        <span className="text-slate-700 font-medium">{shifting.shifting_no}</span>
      </div>

      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <button onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/inventory/shifting'))} aria-label="Back" title="Back" className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg transition">
            <ArrowLeft size={20} />
          </button>
          <h1 className="text-2xl font-bold text-slate-900">{shifting.shifting_no}</h1>
          <StatusBadge status={shifting.status} />
        </div>
        <div className="flex items-center gap-2">
          {isDraft && canApprove && (
            <button
              onClick={handleApprove}
              disabled={isWorking}
              className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition text-sm font-semibold disabled:opacity-50"
            >
              <CheckCircle size={16} /> {isWorking ? 'Approving...' : 'Approve'}
            </button>
          )}
        </div>
      </div>

      {/* Source Request */}
      {shifting.source_request_no && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 mb-4 text-sm text-blue-800">
          Created from Movement Request: <span className="font-semibold">{shifting.source_request_no}</span>
        </div>
      )}

      {/* Shifting Details */}
      <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
        <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b">Shifting Details</h2>
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          <Field label="Shifting No" value={shifting.shifting_no} />
          <Field label="Request Date" value={fmtDate(shifting.request_date)} />
          {!isHidden('warehouse') && <Field label="Warehouse" value={shifting.warehouse_name} />}
          {!isHidden('from_godown') && <Field label="From Godown" value={shifting.from_godown_name} />}
          {!isHidden('to_godown') && <Field label="To Godown" value={shifting.to_godown_name} />}
          {!isHidden('reason_code') && <Field label="Reason Code" value={REASON_LABELS[shifting.reason_code] || shifting.reason_code} />}
          <Field label="Status" value={shifting.status_display} />
          <Field label="Total Qty" value={fmtQty(shifting.total_qty)} />
        </div>
        {shifting.other_reason && !isHidden('other_reason') && (
          <div className="mt-4 pt-4 border-t">
            <p className="text-xs uppercase tracking-wide text-slate-500 font-medium mb-1">Other Reason / Notes</p>
            <p className="text-slate-900 whitespace-pre-wrap">{shifting.other_reason}</p>
          </div>
        )}
      </div>

      {/* Line Items */}
      <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
        <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b">
          Line Items ({(shifting.products || []).length})
        </h2>
        {(!shifting.products || shifting.products.length === 0) ? (
          <p className="text-sm text-slate-400 italic">No line items.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b">
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">#</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Product</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Batch</th>
                  <th className="text-right px-3 py-2 font-semibold text-slate-600">Shift Qty</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">UOM</th>
                </tr>
              </thead>
              <tbody>
                {shifting.products.map((p, idx) => (
                  <tr key={p.id || idx} className="border-b border-slate-50">
                    <td className="px-3 py-2 text-slate-500">{idx + 1}</td>
                    <td className="px-3 py-2">
                      <p className="font-medium text-slate-800">{p.product_name || '-'}</p>
                      {p.product_sku && <p className="text-xs text-slate-400">{p.product_sku}</p>}
                    </td>
                    <td className="px-3 py-2">{p.batch || '-'}</td>
                    <td className="px-3 py-2 text-right font-semibold">{fmtQty(p.quantity)}</td>
                    <td className="px-3 py-2">{p.uom || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Location warning */}
      {(shifting.status === 'APPROVED' || shifting.status === 'SENT') && locStatus === 'denied' && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 mb-4 flex items-start gap-3">
          <XCircle size={20} className="text-red-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-red-800">Location access is required</p>
            <p className="text-sm text-red-600 mt-1">Please enable GPS and allow location access in your browser settings to take photos and dispatch/receive.</p>
            <button onClick={() => { setLocStatus('checking'); getLocation().then((c) => { setUserCoords(c); setLocStatus('granted'); }).catch(() => setLocStatus('denied')); }} className="mt-2 px-3 py-1.5 bg-red-600 text-white rounded text-xs font-medium hover:bg-red-700">Retry Location</button>
          </div>
        </div>
      )}
      {(shifting.status === 'APPROVED' || shifting.status === 'SENT') && locStatus === 'checking' && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-4 text-sm text-blue-700">Requesting your location...</div>
      )}

      {/* Send — From Godown dispatches */}
      {shifting.status === 'APPROVED' && !isHidden('send') && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
          <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b flex items-center gap-2">
            <Send size={18} /> Dispatch (From Godown)
          </h2>
          <p className="text-sm text-slate-600 mb-3">Take a photo of the lorry before dispatching.</p>
          <div className="flex items-start gap-4">
            <div>
              <input
                ref={sendFileRef}
                type="file"
                accept="image/*"
                capture="environment"
                disabled={locStatus !== 'granted'}
                onChange={(e) => onFileSelect(e, setSendPhotoPreview)}
                className="block text-sm text-slate-500 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 disabled:opacity-50"
              />
              {sendPhotoPreview && (
                <img src={sendPhotoPreview} alt="Dispatch preview" className="mt-3 rounded-lg border max-h-48 object-cover" />
              )}
            </div>
            <button
              onClick={handleSend}
              disabled={isWorking || !sendPhotoPreview || locStatus !== 'granted'}
              className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              <Send size={16} /> {isWorking ? 'Sending...' : 'Send'}
            </button>
          </div>
        </div>
      )}

      {/* Receive — To Godown receives */}
      {shifting.status === 'SENT' && !isHidden('receive') && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
          <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b flex items-center gap-2">
            <PackageCheck size={18} /> Receive (To Godown)
          </h2>
          <p className="text-sm text-slate-600 mb-3">Take a photo of the lorry upon arrival.</p>
          <div className="flex items-start gap-4">
            <div>
              <input
                ref={receiveFileRef}
                type="file"
                accept="image/*"
                capture="environment"
                disabled={locStatus !== 'granted'}
                onChange={(e) => onFileSelect(e, setReceivePhotoPreview)}
                className="block text-sm text-slate-500 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-green-50 file:text-green-700 hover:file:bg-green-100 disabled:opacity-50"
              />
              {receivePhotoPreview && (
                <img src={receivePhotoPreview} alt="Arrival preview" className="mt-3 rounded-lg border max-h-48 object-cover" />
              )}
            </div>
            <button
              onClick={handleReceive}
              disabled={isWorking || !receivePhotoPreview || locStatus !== 'granted'}
              className="flex items-center gap-2 px-5 py-2.5 bg-green-600 text-white rounded-lg hover:bg-green-700 transition text-sm font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              <PackageCheck size={16} /> {isWorking ? 'Receiving...' : 'Receive'}
            </button>
          </div>
        </div>
      )}

      {/* Lorry Photos */}
      {(shifting.dispatch_photo || shifting.arrival_photo) && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
          <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b flex items-center gap-2">
            <Camera size={18} /> Lorry Photos
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {shifting.dispatch_photo && (
              <div>
                <p className="text-xs uppercase tracking-wide text-slate-500 font-medium mb-2">Dispatch Photo</p>
                <img src={mediaUrl(shifting.dispatch_photo)} alt="Dispatch" className="rounded-lg border max-h-64 object-cover w-full" />
                <p className="text-xs text-slate-400 mt-1">By {shifting.dispatch_photo_by_name} at {fmtDateTime(shifting.dispatch_photo_at)}</p>
              </div>
            )}
            {shifting.arrival_photo && (
              <div>
                <p className="text-xs uppercase tracking-wide text-slate-500 font-medium mb-2">Arrival Photo</p>
                <img src={mediaUrl(shifting.arrival_photo)} alt="Arrival" className="rounded-lg border max-h-64 object-cover w-full" />
                <p className="text-xs text-slate-400 mt-1">By {shifting.arrival_photo_by_name} at {fmtDateTime(shifting.arrival_photo_at)}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* AI Verification */}
      {shifting.status === 'RECEIVED' && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
          <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b flex items-center gap-2">
            <Bot size={18} /> AI Photo Verification
          </h2>
          {shifting.ai_match_status === 'PENDING' ? (
            <div>
              <p className="text-sm text-slate-600 mb-3">Run AI to compare dispatch and arrival lorry photos.</p>
              <button
                onClick={handleAiVerify}
                disabled={isWorking}
                className="flex items-center gap-2 px-5 py-2.5 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition text-sm font-semibold disabled:opacity-50"
              >
                <Bot size={16} /> {isWorking ? 'Verifying...' : 'Run AI Verification'}
              </button>
            </div>
          ) : (
            <div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                <Field label="AI Status" value={
                  <StatusBadge status={shifting.ai_match_status === 'MATCHED' ? 'APPROVED' : shifting.ai_match_status === 'MISMATCHED' ? 'REJECTED' : shifting.ai_match_status} label={shifting.ai_match_status} />
                } />
                <Field label="Match Score" value={shifting.ai_match_score != null ? `${shifting.ai_match_score}%` : '-'} />
                <Field label="Verified At" value={fmtDateTime(shifting.ai_matched_at)} />
              </div>
              {shifting.ai_match_details && (
                <div className="bg-slate-50 rounded-lg p-3 text-sm">
                  <p><strong>Dispatch Plate:</strong> {shifting.ai_match_details.dispatch_plate || '-'}</p>
                  <p><strong>Arrival Plate:</strong> {shifting.ai_match_details.arrival_plate || '-'}</p>
                  <p><strong>Plate Match:</strong> {shifting.ai_match_details.plate_match ? 'Yes' : 'No'}</p>
                  <p><strong>Visual Match:</strong> {shifting.ai_match_details.visual_match ? 'Yes' : 'No'}</p>
                  <p><strong>Visual Details:</strong> {shifting.ai_match_details.visual_details || '-'}</p>
                  <p><strong>Reason:</strong> {shifting.ai_match_details.reason || '-'}</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Manual Verification */}
      {shifting.status === 'RECEIVED' && shifting.manual_verify_status === 'PENDING' && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
          <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b flex items-center gap-2">
            <ShieldCheck size={18} /> Manual Verification
          </h2>
          <p className="text-sm text-slate-600 mb-3">Review the photos and AI results, then approve or reject.</p>
          <div className="mb-3">
            <label className="block text-sm font-medium text-slate-700 mb-1">Remarks</label>
            <textarea
              value={manualRemarks}
              onChange={(e) => setManualRemarks(e.target.value)}
              rows={2}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
              placeholder="Optional remarks..."
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => handleManualVerify('APPROVED')}
              disabled={isWorking}
              className="flex items-center gap-2 px-5 py-2.5 bg-green-600 text-white rounded-lg hover:bg-green-700 transition text-sm font-semibold disabled:opacity-50"
            >
              <CheckCircle size={16} /> {isWorking ? 'Processing...' : 'Approve & Close'}
            </button>
            <button
              onClick={() => handleManualVerify('REJECTED')}
              disabled={isWorking}
              className="flex items-center gap-2 px-5 py-2.5 border border-red-300 text-red-600 rounded-lg hover:bg-red-50 transition text-sm font-medium disabled:opacity-50"
            >
              <XCircle size={16} /> Reject
            </button>
          </div>
        </div>
      )}

      {/* Manual Verification Result */}
      {shifting.manual_verify_status !== 'PENDING' && (
        <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5 mb-4">
          <h2 className="text-lg font-semibold text-slate-800 mb-4 pb-2 border-b flex items-center gap-2">
            <ShieldCheck size={18} /> Manual Verification Result
          </h2>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            <Field label="Status" value={
              <StatusBadge status={shifting.manual_verify_status} />
            } />
            <Field label="Verified By" value={shifting.manual_verified_by_name} />
            <Field label="Verified At" value={fmtDateTime(shifting.manual_verified_at)} />
          </div>
          {shifting.manual_verify_remarks && (
            <div className="mt-3 pt-3 border-t">
              <p className="text-xs uppercase tracking-wide text-slate-500 font-medium mb-1">Remarks</p>
              <p className="text-slate-900 text-sm">{shifting.manual_verify_remarks}</p>
            </div>
          )}
        </div>
      )}
    </MainLayout>
  );
}
