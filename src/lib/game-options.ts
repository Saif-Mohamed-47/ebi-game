import type { CaseCategory, EgyptianSetting, RoomMode } from '@/types/game';

export const CASE_CATEGORY_OPTIONS: {
  id: CaseCategory;
  title: string;
  badge: string;
  description: string;
}[] = [
  {
    id: 'fictional',
    title: 'قضايا عادية (خيالية)',
    badge: 'أجواء مصرية 100%',
    description:
      'قصص خيالية يولدها الذكاء الاصطناعي في أماكن مصرية: قهوة بلدي، فرح شعبي، يخت في مارينا، عزبة في الصعيد، أو شقة في وسط البلد.',
  },
  {
    id: 'real_old',
    title: 'قضايا حقيقية قديمة',
    badge: 'مستوحاة من قضية حقيقية قديمة، الأسماء متغيرة',
    description:
      'قضايا تاريخية مقفولة من ملف القضايا الموثّق مع تغيير كل الأسماء وكشف المصادر في النهاية (القضايا ذات الملاحظات معطّلة تلقائياً).',
  },
  {
    id: 'inspired_by_real',
    title: 'مستوحاة من حقيقية',
    badge: 'حيلة حقيقية + قصة جديدة',
    description:
      'قصة وشخصيات وأماكن جديدة تماماً مبنية على حيلة جنائية حقيقية من قاعدة الحيل مع فحص منطقي تلقائي قبل اللعب.',
  },
];

export const EGYPTIAN_SETTING_OPTIONS: {
  id: EgyptianSetting;
  label: string;
  emoji: string;
}[] = [
  { id: 'random', label: 'عشوائي (مفاجأة)', emoji: '🎲' },
  { id: 'ahwa', label: 'قهوة بلدي', emoji: '☕' },
  { id: 'farah', label: 'فرح شعبي', emoji: '🎉' },
  { id: 'yacht_marina', label: 'يخت في مارينا', emoji: '🛥️' },
  { id: 'ezba_saeid', label: 'عزبة في الصعيد', emoji: '🌴' },
  { id: 'wust_elbalad', label: 'شقة في وسط البلد', emoji: '🏛️' },
];

export const ROOM_MODE_OPTIONS: {
  id: RoomMode;
  title: string;
  subtitle: string;
}[] = [
  {
    id: 'online',
    title: 'كل واحد من موبايله',
    subtitle: 'غرفة أونلاين بكود من 6 حروف مع مزامنة فورية بين الأجهزة',
  },
  {
    id: 'single_phone',
    title: 'موبايل واحد على الترابيزة',
    subtitle: 'تمرير الموبايل بين الصحاب على نفس الجهاز من غير إنترنت للغرف',
  },
];
