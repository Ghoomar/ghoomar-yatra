import type { Metadata } from 'next';
import { Cormorant_Garamond } from 'next/font/google';

const cormorantGaramond = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  display: 'swap',
  variable: '--font-cormorant-garamond',
});

export const metadata: Metadata = {
  title: 'My Account | Ghoomar Yatra',
  description: 'Your personal courtyard space at Ghoomar Yatra.',
};

export default function AccountLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div
      className={`${cormorantGaramond.variable} w-full min-w-0`}
      data-account-root="courtyard"
    >
      {children}
    </div>
  );
}
