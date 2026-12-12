// Four voice bars on a teal tile: the meeting becomes a minuta. Same drawing as public/favicon.svg.
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="brand-mark">
      <rect width="32" height="32" rx="9" fill="#0f7b6c" />
      <rect x="7" y="13" width="3.4" height="6" rx="1.7" fill="#fff" />
      <rect x="12.9" y="8" width="3.4" height="16" rx="1.7" fill="#fff" />
      <rect x="18.8" y="11" width="3.4" height="10" rx="1.7" fill="#fff" />
      <rect x="24.7" y="14.5" width="3.4" height="3" rx="1.5" fill="#fff" opacity="0.7" />
    </svg>
  )
}
