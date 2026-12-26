import React from 'react'

const brand = 'Bizamiz CMS'

const Mark = ({ size }: { size: number }) => (
  <svg aria-hidden="true" focusable="false" viewBox="0 0 32 32" width={size} height={size}>
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M8 3h16a5 5 0 0 1 5 5v16a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Zm2 5v16h7.5a4.5 4.5 0 0 0 2.5-8.25A4.25 4.25 0 0 0 17 8h-7Zm3 3v3.5h3.75a1.75 1.75 0 0 0 0-3.5H13Zm0 6.5V21h4.5a1.75 1.75 0 0 0 0-3.5H13Z"
    />
  </svg>
)

export const Icon = () => (
  <span aria-label={brand} lang="en" role="img">
    <Mark size={24} />
  </span>
)

export const Logo = () => (
  <span
    aria-label={brand}
    lang="en"
    role="img"
    style={{
      alignItems: 'center',
      display: 'flex',
      flexWrap: 'wrap',
      fontSize: '1.5rem',
      fontWeight: 700,
      gap: '0.5rem',
      justifyContent: 'center',
    }}
  >
    <Mark size={36} />
    <bdi>{brand}</bdi>
  </span>
)
