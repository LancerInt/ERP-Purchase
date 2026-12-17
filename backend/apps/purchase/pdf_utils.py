"""Merge multiple uploaded files (images + PDFs) into one compressed PDF."""

import io
import fitz  # PyMuPDF
from PIL import Image


def merge_files_to_pdf(uploaded_files):
    """Accept a list of Django UploadedFile objects, return (bytes, page_count).

    Supported inputs: PDF, JPEG, PNG, TIFF, BMP, GIF, WebP.
    All pages are collected into a single PDF, then garbage-collected
    and deflate-compressed to keep the file size small.
    """
    merged = fitz.open()

    for f in uploaded_files:
        raw = f.read()
        content_type = (getattr(f, 'content_type', '') or '').lower()
        name = (getattr(f, 'name', '') or '').lower()

        is_pdf = content_type == 'application/pdf' or name.endswith('.pdf')

        if is_pdf:
            src = fitz.open(stream=raw, filetype='pdf')
            merged.insert_pdf(src)
            src.close()
        else:
            img = Image.open(io.BytesIO(raw))
            if img.mode in ('RGBA', 'P', 'LA'):
                img = img.convert('RGB')

            img_bytes = io.BytesIO()
            img.save(img_bytes, format='JPEG', quality=80, optimize=True)
            img_bytes.seek(0)

            img_pdf = fitz.open()
            w, h = img.size
            page = img_pdf.new_page(width=w, height=h)
            page.insert_image(fitz.Rect(0, 0, w, h), stream=img_bytes.read())
            merged.insert_pdf(img_pdf)
            img_pdf.close()
            img.close()

    out = io.BytesIO()
    merged.save(out, garbage=4, deflate=True)
    page_count = len(merged)
    merged.close()
    out.seek(0)
    return out.read(), page_count
