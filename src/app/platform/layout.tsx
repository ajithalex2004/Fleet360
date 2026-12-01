import React from 'react';
import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './platform-theme.css';

const archivo = localFont({
  src: '../fonts/archivo-latin-variable.woff2',
  weight: '600 700',
  style: 'normal',
  variable: '--font-pf-headline',
  display: 'swap',
});

const plusJakartaSans = localFont({
  src: '../fonts/plus-jakarta-sans-latin-variable.woff2',
  weight: '400 700',
  style: 'normal',
  variable: '--font-pf-body',
  display: 'swap',
});

const redHatMono = localFont({
  src: '../fonts/red-hat-mono-latin-500.woff2',
  weight: '500',
  style: 'normal',
  variable: '--font-pf-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Enterprise Directory',
  description: 'Fleet360 Enterprise split directory & live module inspector across all 24 mobility modules.',
};

export default function PlatformLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${archivo.variable} ${plusJakartaSans.variable} ${redHatMono.variable}`}>
      {children}
    </div>
  );
}
