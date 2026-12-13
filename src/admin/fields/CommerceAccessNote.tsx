'use client'

import { useFormFields } from '@payloadcms/ui'
import React from 'react'

/**
 * Explains why the pricing/stock controls are absent: either the document is
 * connected to Bizamiz (the platform's projection is the authority) or the
 * signed-in member is an editor, not the owner. The fields are hidden by
 * `admin.condition` and refused by field access; an unexplained gap reads as a
 * broken page, so this is one sentence in the existing admin chip.
 */
export const CommerceAccessNote: React.FC = () => {
  const connected = useFormFields(([fields]) =>
    Boolean(
      fields['bizamiz.connected']?.value ??
        (fields.bizamiz?.value as Record<string, unknown> | undefined)?.connected,
    ),
  )

  return (
    <p className="bizamiz-chip bizamiz-chip--warn">
      {connected
        ? 'این محصول به بیزامیز متصل است؛ قیمت و موجودی تصویرِ سامانهٔ مبدأ است و در «اتصال بیزامیز» نمایش داده می‌شود. تغییر قیمت فروش از همان بخش ثبت می‌شود.'
        : 'قیمت، فروش ویژه، موجودی و تنوع‌ها در اختیار مالک سایت است. شما محتوای محصول را ویرایش می‌کنید؛ این مقدارها فقط نمایش داده می‌شوند و تغییرشان ذخیره نمی‌شود.'}
    </p>
  )
}

export default CommerceAccessNote
