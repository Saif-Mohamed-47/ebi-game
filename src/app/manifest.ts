import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'EBI — Egyptian Bureau of Investigation',
    short_name: 'EBI',
    description: 'لعبة تحقيق مصرية بالذكاء الاصطناعي لقعدات الصحاب',
    start_url: '/',
    display: 'standalone',
    background_color: '#080b12',
    theme_color: '#080b12',
    dir: 'rtl',
    lang: 'ar-EG',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
    ],
  };
}
