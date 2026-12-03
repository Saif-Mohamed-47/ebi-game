import type { Metadata, Viewport } from 'next';
import { Cairo, IBM_Plex_Mono } from 'next/font/google';
import { StorageSanitizer } from '@/components/StorageSanitizer';
import './globals.css';

const cairo = Cairo({
  variable: '--font-cairo',
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700', '800', '900'],
});

const ibmPlexMono = IBM_Plex_Mono({
  variable: '--font-ibm-mono',
  subsets: ['latin'],
  weight: ['500', '700'],
});

const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ebi-game-cyi2.vercel.app';

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: {
    default: 'EBI — Egyptian Bureau of Investigation | لعبة تحقيق مصرية بالذكاء الاصطناعي',
    template: '%s | EBI',
  },
  description:
    'EBI (Egyptian Bureau of Investigation): لعبة تحقيق مصرية لقعدات الصحاب بالذكاء الاصطناعي. الجاني شخصية AI مش لاعب، حقّقوا مع المشتبه فيهم واكشفوا الحقيقة.',
  applicationName: 'EBI',
  keywords: [
    'EBI',
    'Egyptian Bureau of Investigation',
    'لعبة تحقيق',
    'ألعاب قعدات الصحاب',
    'ذكاء اصطناعي',
    'تحقيق جرائم',
  ],
  openGraph: {
    title: 'EBI — Egyptian Bureau of Investigation',
    description: 'لعبة تحقيق مصرية بالذكاء الاصطناعي لقعدات الصحاب — الجاني شخصية AI!',
    url: appUrl,
    siteName: 'EBI',
    locale: 'ar_EG',
    type: 'website',
  },
};

export const viewport: Viewport = {
  themeColor: '#080b12',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" className="dark" suppressHydrationWarning>
      <body
        suppressHydrationWarning
        className={`${cairo.variable} ${ibmPlexMono.variable} min-h-screen overflow-x-hidden bg-[#080b12] font-sans text-slate-100 antialiased selection:bg-amber-500/30 selection:text-amber-100`}
      >
        <StorageSanitizer />
        <div className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(circle_at_top_right,rgba(217,119,6,0.12),transparent_42%),radial-gradient(circle_at_bottom_left,rgba(153,27,27,0.12),transparent_45%)]" />
        {children}
      </body>
    </html>
  );
}
