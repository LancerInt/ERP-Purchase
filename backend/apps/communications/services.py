import io
import re
from django.conf import settings


class TemplateEngine:
    """Replace {{placeholder}} tags in a template string with context values."""

    def render(self, template_text, context):
        text = template_text or ''
        for key, value in context.items():
            text = text.replace('{{' + key + '}}', str(value) if value else '')
        text = re.sub(r'\{\{[a-zA-Z_]+\}\}', '', text)
        return text


class PDFGenerator:
    """Render a template's HTML to a real PDF (xhtml2pdf / ReportLab).

    xhtml2pdf is pure-Python (no system binaries), so it works on this
    standalone where WeasyPrint's native deps aren't available. If the
    library is missing or a document fails to render, we fall back to the
    old behaviour of returning the raw HTML bytes, so a PDF send never hard-
    fails — it just degrades to an HTML attachment.
    """

    @staticmethod
    def build_full_html(template, context):
        engine = TemplateEngine()
        header = engine.render(getattr(template, 'pdf_header_html', '') or '', context)
        body = engine.render(getattr(template, 'pdf_body_html', '') or '', context)
        footer = engine.render(getattr(template, 'pdf_footer_html', '') or '', context)
        if not header and not body and not footer:
            body = engine.render(getattr(template, 'body_html', '') or '', context)
        return f'<html><body>{header}{body}{footer}</body></html>'

    @staticmethod
    def generate(full_html):
        """Return a BytesIO of a real PDF for `full_html`, else the HTML bytes."""
        try:
            from xhtml2pdf import pisa
            buf = io.BytesIO()
            result = pisa.CreatePDF(src=full_html, dest=buf, encoding='utf-8')
            if not result.err and buf.getbuffer().nbytes:
                buf.seek(0)
                return buf
        except Exception:
            pass
        buf = io.BytesIO(full_html.encode('utf-8'))
        buf.seek(0)
        return buf


def get_mailer(purpose='purchase', company_code=None):
    purpose_upper = purpose.upper()

    # 1. Try company-prefixed: e.g. UAI_PURCHASE_EMAIL_HOST_USER
    if company_code:
        prefix = f'{company_code}_{purpose_upper}'
        user = getattr(settings, f'{prefix}_EMAIL_HOST_USER', None)
        if user:
            from_email = getattr(settings, f'{prefix}_FROM_EMAIL', user)
            host = getattr(settings, f'{prefix}_EMAIL_HOST', None) or settings.EMAIL_HOST
            port = int(getattr(settings, f'{prefix}_EMAIL_PORT', None) or settings.EMAIL_PORT)
            password = getattr(settings, f'{prefix}_EMAIL_HOST_PASSWORD', '')
            from django.core.mail import get_connection
            conn = get_connection(
                host=host, port=port,
                username=user, password=password,
                use_tls=True,
            )
            return (from_email, conn)

    # 2. Fall back to generic (non-prefixed): e.g. PURCHASE_EMAIL_HOST_USER
    generic_user = getattr(settings, f'{purpose_upper}_EMAIL_HOST_USER', None)
    if generic_user:
        from_email = getattr(settings, f'{purpose_upper}_FROM_EMAIL', generic_user)
        host = getattr(settings, f'{purpose_upper}_EMAIL_HOST', None) or settings.EMAIL_HOST
        port = int(getattr(settings, f'{purpose_upper}_EMAIL_PORT', None) or settings.EMAIL_PORT)
        password = getattr(settings, f'{purpose_upper}_EMAIL_HOST_PASSWORD', '')
        from django.core.mail import get_connection
        conn = get_connection(
            host=host, port=port,
            username=generic_user, password=password,
            use_tls=True,
        )
        return (from_email, conn)

    # 3. Fall back to Django default
    from_email = getattr(settings, 'DEFAULT_FROM_EMAIL', 'purchase@company.com')
    return (from_email, None)
