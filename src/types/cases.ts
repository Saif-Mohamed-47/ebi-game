export interface TrickTaxonomyItem {
  id: string;
  name: string;
  desc: string;
}

export interface CaseSourceLink {
  title: string;
  url: string;
}

export interface HistoricalCaseRecord {
  id: string;
  year: number;
  country: string;
  region: 'egypt' | 'intl';
  category: string;
  trick_id: string;
  sources: CaseSourceLink[];
  caveat?: string;
  difficulty_guess: number;
  summary_ar: string;
  clues_ar: string[];
  resolution_ar: string;
  trick_ar: string;
  name_note: string;
}

export interface CasesDatabase {
  count: number;
  egypt: number;
  international: number;
  taxonomy: TrickTaxonomyItem[];
  cases: HistoricalCaseRecord[];
}
