import React from 'react';

/**
 * Pantau Pangan mark: a leaf (pangan) whose midrib is a rising price line (pantau).
 */
export function LogoMark({ size = 32, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="9" fill="#F2C46B" />
      <path d="M7 25C7 13.5 14 7 25.5 7C25.5 18.5 19 25 7 25Z" fill="#232C6B" />
      <polyline
        points="9.5,22 13.5,17.5 16.5,19.5 22,12.5"
        fill="none"
        stroke="#F2C46B"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="22" cy="12.5" r="1.9" fill="#F2C46B" />
    </svg>
  );
}

export default function Logo({ size = 32, tone = 'light' }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark size={size} />
      <span
        className={`font-display font-bold tracking-[-0.02em] leading-none ${
          tone === 'light' ? 'text-white' : 'text-[#141A33]'
        }`}
        style={{ fontSize: Math.round(size * 0.56) }}
      >
        Pantau Pangan
      </span>
    </span>
  );
}
