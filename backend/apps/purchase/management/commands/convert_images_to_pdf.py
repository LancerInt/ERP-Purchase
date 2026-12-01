"""
One-time management command to convert existing image attachments to PDF.
Usage: python manage.py convert_images_to_pdf
"""
from django.core.management.base import BaseCommand
from apps.purchase.models import PurchaseAttachment


class Command(BaseCommand):
    help = "Convert all existing JPG/PNG/WEBP attachments to PDF using Pillow"

    def handle(self, *args, **options):
        from PIL import Image as PILImage
        from io import BytesIO
        from django.core.files.base import ContentFile

        exts = ('jpg', 'jpeg', 'png', 'webp')
        qs = PurchaseAttachment.objects.all()
        candidates = [a for a in qs if (a.file_name or '').rsplit('.', 1)[-1].lower() in exts]

        self.stdout.write(f"Found {len(candidates)} image attachment(s) to convert.")

        converted = 0
        failed = 0
        for att in candidates:
            try:
                att.file.seek(0)
                img = PILImage.open(att.file)
                if img.mode in ('RGBA', 'P', 'LA'):
                    img = img.convert('RGB')
                buf = BytesIO()
                img.save(buf, format='PDF')
                pdf_name = att.file_name.rsplit('.', 1)[0] + '.pdf'
                att.file.save(pdf_name, ContentFile(buf.getvalue()), save=False)
                att.file_name = pdf_name
                att.file_size = buf.tell()
                att.file_type = 'application/pdf'
                att.save(update_fields=['file', 'file_name', 'file_size', 'file_type'])
                converted += 1
                self.stdout.write(f"  Converted: {pdf_name}")
            except Exception as e:
                failed += 1
                self.stderr.write(f"  Failed: {att.file_name} — {e}")

        self.stdout.write(self.style.SUCCESS(
            f"Done. Converted {converted}/{len(candidates)} attachments"
            f"{f', {failed} failed' if failed else ''}."
        ))
