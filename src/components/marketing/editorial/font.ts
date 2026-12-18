import localFont from 'next/font/local';

// Calibri is used where installed (Windows / Office); Carlito is its
// metric-compatible open-source twin, self-hosted locally so builds never
// depend on Google Fonts network availability.
export const carlito = localFont({
  src: [
    { path: '../../../app/fonts/carlito-latin-400.woff2', weight: '400', style: 'normal' },
    { path: '../../../app/fonts/carlito-latin-700.woff2', weight: '700', style: 'normal' },
    { path: '../../../app/fonts/carlito-latin-400-italic.woff2', weight: '400', style: 'italic' },
    { path: '../../../app/fonts/carlito-latin-700-italic.woff2', weight: '700', style: 'italic' },
  ],
  variable: '--font-carlito',
  display: 'swap',
});
