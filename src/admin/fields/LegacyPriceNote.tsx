'use client'

import React from 'react'

/**
 * One sentence that keeps the two legacy price columns honest.
 *
 * `compareAtPrice` was a display value with no time semantics, so it cannot be
 * promoted to "the sale price": a shop may have typed last season's price there
 * two years ago. A real sale is `salePrice` + a window, and the effective price
 * is computed from it.
 */
export const LegacyPriceNote: React.FC = () => (
  <p className="bizamiz-muted">
    «قیمت پیشین» فقط برای نمایش خط‌خورده است. فروش ویژه با «قیمت فروش ویژه» و بازهٔ زمانی آن تعریف می‌شود و
    «قیمت مؤثر» هنگام خواندن از همین دو محاسبه می‌شود — قیمت پیشین هیچ‌وقت به‌عنوان فروش فعال تفسیر نمی‌شود.
  </p>
)

export default LegacyPriceNote
