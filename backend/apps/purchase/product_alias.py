"""Vendor product names — "this vendor calls it X, we call it product P".

Factories name products their own way ("Container HDPE Yellow - 250 ml");
vendors print theirs ("HDPE CONTAINER (250ML TAPPER YELLOW)"). Each confirmed
match is remembered per vendor in VendorProductMapping so the next bill from
that vendor matches exactly, without fuzzy guessing or a popup.
"""
import re


def _keys(name):
    """Lookup keys for a bill line name: the full text and the name before any
    size/spec bracket, both lowercased and space-collapsed."""
    full = re.sub(r'\s+', ' ', str(name or '')).strip().lower()
    bare = re.split(r'[(\[]', full, maxsplit=1)[0].strip()
    return [k for k in dict.fromkeys([full, bare]) if k]


def remembered_product_id(vendor_id, name):
    """Product id this vendor's wording was mapped to before, or None."""
    if not vendor_id:
        return None
    from .models import VendorProductMapping
    keys = _keys(name)
    if not keys:
        return None
    hit = (VendorProductMapping.objects
           .filter(vendor_id=vendor_id, extracted_text__in=keys, is_active=True)
           .values_list('extracted_text', 'product_id'))
    by_key = dict(hit)
    for k in keys:          # full name wins over the bare name
        if k in by_key:
            return by_key[k]
    return None


def remember(vendor_id, name, product_id, user=None):
    """Upsert the mapping for (vendor, full name). Best-effort."""
    keys = _keys(name)
    if not (vendor_id and product_id and keys):
        return None
    from .models import VendorProductMapping
    obj, _created = VendorProductMapping.objects.update_or_create(
        vendor_id=vendor_id, extracted_text=keys[0],
        defaults={'product_id': product_id, 'is_active': True,
                  'extracted_text_display': str(name).strip()[:255],
                  'created_by': getattr(user, 'stakeholder_profile', None)})
    return obj
