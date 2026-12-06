// Small inline icons: no icon font, so they render the same everywhere.
const base = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true } as const;

export const HalfCircle = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" />
  </svg>
);

export const Moon = () => (
  <svg {...base}>
    <path
      d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
);

export const Sun = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

export const Branch = () => (
  <svg {...base} width={12} height={12}>
    <circle cx="4" cy="3" r="1.6" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="4" cy="13" r="1.6" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="12" cy="5" r="1.6" stroke="currentColor" strokeWidth="1.4" />
    <path d="M4 4.6v6.8M12 6.6c0 3-8 2-8 4.8" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);
