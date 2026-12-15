import datetime

from django.db.models import Q
from django.utils import timezone
from rest_framework import viewsets, status
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import EmailTemplate, EmailLog
from .serializers import EmailTemplateSerializer, EmailLogSerializer


def _fmt_addr(addr):
    if not addr:
        return ''
    if isinstance(addr, str):
        return addr.strip()
    if isinstance(addr, list):
        return ', '.join(str(a).strip() for a in addr if str(a).strip())
    if isinstance(addr, dict):
        parts = []
        for k in ('street', 'line1', 'address_line', 'raw_address', 'line',
                  'city', 'district', 'state', 'pincode', 'postal_code', 'pin', 'country'):
            v = addr.get(k, '')
            if v:
                parts.append(str(v).strip())
        return ', '.join(parts) if parts else str(addr)
    return str(addr)


class EmailTemplateViewSet(viewsets.ModelViewSet):
    serializer_class = EmailTemplateSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        qs = EmailTemplate.objects.filter(is_active=True)
        ttype = self.request.query_params.get('type')
        if ttype:
            qs = qs.filter(Q(template_type=ttype) | Q(template_type='general'))
        return qs

    @action(detail=True, methods=['post'])
    def preview(self, request, pk=None):
        template = self.get_object()
        context = self._build_preview_context(request)
        html = template.body_html
        for key, val in context.items():
            html = html.replace('{{' + key + '}}', str(val))
        subject = template.subject
        for key, val in context.items():
            subject = subject.replace('{{' + key + '}}', str(val))
        return Response({
            'subject': subject,
            'body_html': html,
            'context_data': context,
        })

    @staticmethod
    def _build_preview_context(request):
        rfq_id = request.data.get('rfq_id')
        vendor_id = request.data.get('vendor_id')
        product_ids = request.data.get('product_ids') or []

        company = None
        rfq = None
        vendor = None

        if rfq_id:
            from purchase.models import RFQHeader
            try:
                rfq = RFQHeader.objects.select_related().get(pk=rfq_id)
                for pr in rfq.linked_prs.select_related('company').all():
                    if pr.company_id:
                        company = pr.company
                        break
                if not company:
                    for pr in rfq.linked_prs.select_related('warehouse__company').all():
                        wh = getattr(pr, 'warehouse', None)
                        if wh and getattr(wh, 'company_id', None):
                            company = wh.company
                            break
            except RFQHeader.DoesNotExist:
                pass

        if vendor_id:
            from master.models import Vendor
            try:
                vendor = Vendor.objects.get(pk=vendor_id)
            except Vendor.DoesNotExist:
                pass

        product_table = ''
        if rfq:
            product_id_strs = [str(x) for x in product_ids] if product_ids else []
            lines = []
            for pr in rfq.linked_prs.prefetch_related('lines__product_service', 'lines__service_catalogue').all():
                for ln in pr.lines.all():
                    if ln.allow_rfq_skip:
                        continue
                    if product_id_strs:
                        if ln.product_service_id and str(ln.product_service_id) not in product_id_strs:
                            continue
                        if ln.service_catalogue_id and f'SERVICE:{ln.service_catalogue_id}' not in product_id_strs:
                            continue
                    ps = ln.product_service
                    sc = getattr(ln, 'service_catalogue', None)
                    name = ''
                    if ps:
                        name = getattr(ps, 'product_name', '') or getattr(ps, 'name', '') or ''
                    elif sc:
                        name = getattr(sc, 'name', '') or ''
                    else:
                        name = ln.description_override or ''
                    lines.append({
                        'name': name,
                        'qty': ln.quantity_requested or 0,
                        'uom': ln.uom or '',
                    })
            if lines:
                rows = ''.join(
                    f'<tr><td>{l["name"]}</td><td>{l["qty"]}</td><td>{l["uom"]}</td></tr>'
                    for l in lines
                )
                product_table = (
                    '<table><tr><th>Product</th><th>Qty</th><th>UOM</th></tr>'
                    + rows + '</table>'
                )

        from communications.services import get_mailer
        company_code = getattr(company, 'company_code', None)
        purchase_email = get_mailer('purchase', company_code)[0] if company_code else ''

        return {
            'company_name': (getattr(company, 'legal_name', '') or '') if company else request.data.get('company_name', ''),
            'company_address': _fmt_addr(getattr(company, 'registered_address', None)) if company else request.data.get('company_address', ''),
            'company_email': (getattr(company, 'contact_email', '') or purchase_email) if company else '',
            'company_phone': (getattr(company, 'contact_phone', '') or '') if company else '',
            'vendor_name': (vendor.vendor_name if vendor else request.data.get('vendor_name', '')),
            'vendor_email': (vendor.contact_email if vendor else request.data.get('vendor_email', '')),
            'rfq_number': (rfq.rfq_no if rfq else request.data.get('rfq_number', '')),
            'date': request.data.get('date', datetime.date.today().strftime('%d-%b-%Y')),
            'notes': request.data.get('notes', ''),
            'product_table': product_table or request.data.get('product_table', ''),
        }


class EmailLogViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = EmailLogSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        qs = EmailLog.objects.select_related('vendor', 'template', 'rfq')
        rfq = self.request.query_params.get('rfq')
        po = self.request.query_params.get('po')
        if rfq:
            qs = qs.filter(rfq_id=rfq)
        if po:
            qs = qs.filter(po_id=po)
        return qs


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def email_suggestions(request):
    q = request.query_params.get('q', '').strip()
    limit = int(request.query_params.get('limit', 8))
    if len(q) < 2:
        return Response([])

    from master.models import Vendor, Customer
    results = []
    for v in Vendor.objects.filter(
        Q(contact_email__icontains=q) | Q(vendor_name__icontains=q),
        is_active=True,
    ).exclude(contact_email='')[:limit]:
        results.append({
            'email': v.contact_email,
            'name': v.vendor_name,
            'type': 'vendor',
        })
    for c in Customer.objects.filter(
        Q(contact_email__icontains=q) | Q(customer_name__icontains=q),
        is_active=True,
    ).exclude(contact_email='')[:limit]:
        results.append({
            'email': c.contact_email,
            'name': c.customer_name,
            'type': 'customer',
        })
    return Response(results[:limit])


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def send_rfq_emails(request):
    rfq_id = request.data.get('rfq_id')
    template_id = request.data.get('template_id')
    vendor_ids = request.data.get('vendor_ids', [])

    if not rfq_id or not template_id or not vendor_ids:
        return Response(
            {'error': 'rfq_id, template_id, and vendor_ids are required'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    from purchase.models import RFQHeader
    from master.models import Vendor

    try:
        rfq = RFQHeader.objects.get(pk=rfq_id)
    except RFQHeader.DoesNotExist:
        return Response({'error': 'RFQ not found'}, status=status.HTTP_404_NOT_FOUND)

    try:
        template = EmailTemplate.objects.get(pk=template_id)
    except EmailTemplate.DoesNotExist:
        return Response({'error': 'Template not found'}, status=status.HTTP_404_NOT_FOUND)

    # Resolve company from linked PRs
    company = None
    for pr in rfq.linked_prs.select_related('company').all():
        if pr.company_id:
            company = pr.company
            break
    if not company:
        for pr in rfq.linked_prs.select_related('warehouse__company').all():
            wh = getattr(pr, 'warehouse', None)
            if wh and getattr(wh, 'company_id', None):
                company = wh.company
                break

    company_name = (getattr(company, 'legal_name', '') or '') if company else ''
    company_address = _fmt_addr(getattr(company, 'registered_address', None)) if company else ''
    company_email = (getattr(company, 'contact_email', '') or '') if company else ''
    company_phone = (getattr(company, 'contact_phone', '') or '') if company else ''

    # Build product table
    vendor_products_map = request.data.get('vendor_products') or {}

    vendors = Vendor.objects.filter(pk__in=vendor_ids)
    sent = []
    for vendor in vendors:
        # Build per-vendor product table
        v_product_ids = vendor_products_map.get(str(vendor.id), [])
        v_pid_strs = [str(x) for x in v_product_ids] if v_product_ids else []
        lines = []
        for pr in rfq.linked_prs.prefetch_related('lines__product_service', 'lines__service_catalogue').all():
            for ln in pr.lines.all():
                if ln.allow_rfq_skip:
                    continue
                if v_pid_strs:
                    if ln.product_service_id and str(ln.product_service_id) not in v_pid_strs:
                        continue
                    if ln.service_catalogue_id and f'SERVICE:{ln.service_catalogue_id}' not in v_pid_strs:
                        continue
                ps = ln.product_service
                sc = getattr(ln, 'service_catalogue', None)
                name = ''
                if ps:
                    name = getattr(ps, 'product_name', '') or getattr(ps, 'name', '') or ''
                elif sc:
                    name = getattr(sc, 'name', '') or ''
                else:
                    name = ln.description_override or ''
                lines.append({
                    'name': name,
                    'qty': ln.quantity_requested or 0,
                    'uom': ln.uom or '',
                })
        product_table = ''
        if lines:
            rows = ''.join(
                f'<tr><td>{l["name"]}</td><td>{l["qty"]}</td><td>{l["uom"]}</td></tr>'
                for l in lines
            )
            product_table = '<table><tr><th>Product</th><th>Qty</th><th>UOM</th></tr>' + rows + '</table>'

        context = {
            'company_name': company_name,
            'company_address': company_address,
            'company_email': company_email,
            'company_phone': company_phone,
            'vendor_name': vendor.vendor_name,
            'vendor_email': vendor.contact_email,
            'rfq_number': rfq.rfq_no,
            'date': timezone.now().strftime('%d-%b-%Y'),
            'notes': '',
            'product_table': product_table,
        }
        subject = template.subject
        body = template.body_html
        for key, val in context.items():
            subject = subject.replace('{{' + key + '}}', str(val))
            body = body.replace('{{' + key + '}}', str(val))

        recipient = vendor.contact_email
        log = EmailLog.objects.create(
            rfq=rfq,
            template=template,
            vendor=vendor,
            to_email=recipient or 'no-email@example.com',
            subject=subject,
            body_html=body,
            status='PENDING',
            created_by=request.user,
        )
        if recipient:
            import threading
            _log_id = log.id
            _subject = subject
            _body = body
            _recipient = recipient

            _cc = getattr(company, 'company_code', None) if company else None

            def _send(_lid=_log_id, _subj=_subject, _b=_body, _r=_recipient, _cc=_cc):
                try:
                    from django.core.mail import EmailMessage as DjangoEmail
                    from communications.services import get_mailer
                    from_email, conn = get_mailer('purchase', _cc)
                    email = DjangoEmail(
                        subject=_subj, body=_b,
                        from_email=from_email,
                        to=[_r], connection=conn,
                    )
                    email.content_subtype = 'html'
                    email.send(fail_silently=False)
                    EmailLog.objects.filter(pk=_lid).update(status='SENT')
                except Exception as exc:
                    import logging
                    logging.getLogger('communications').error('RFQ email failed: %s', exc)
                    EmailLog.objects.filter(pk=_lid).update(status='FAILED')

            threading.Thread(target=_send, daemon=True).start()
        sent.append(vendor.vendor_name)

    return Response({
        'message': f'RFQ emails sent to {len(sent)} vendor(s)',
        'vendors': sent,
    })


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def resolved_sender(request):
    company_code = request.query_params.get('company_code')
    from communications.services import get_mailer
    email, conn = get_mailer('purchase', company_code)
    return Response({
        'email': email or '',
        'name': 'Purchase Department',
        'is_configured': bool(email),
    })
