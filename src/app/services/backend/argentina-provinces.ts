export interface ArgentinaProvinceOption {
  readonly code: string;
  readonly name: string;
}

export const DEFAULT_ARGENTINA_PROVINCE = 'CABA';

export const ARGENTINA_PROVINCES: readonly ArgentinaProvinceOption[] = [
  { code: 'CABA', name: 'Ciudad Autónoma de Buenos Aires' },
  { code: 'BA', name: 'Buenos Aires' },
  { code: 'CAT', name: 'Catamarca' },
  { code: 'CHA', name: 'Chaco' },
  { code: 'CHU', name: 'Chubut' },
  { code: 'CBA', name: 'Córdoba' },
  { code: 'COR', name: 'Corrientes' },
  { code: 'ER', name: 'Entre Ríos' },
  { code: 'FOR', name: 'Formosa' },
  { code: 'JUJ', name: 'Jujuy' },
  { code: 'LP', name: 'La Pampa' },
  { code: 'LR', name: 'La Rioja' },
  { code: 'MZA', name: 'Mendoza' },
  { code: 'MIS', name: 'Misiones' },
  { code: 'NQN', name: 'Neuquén' },
  { code: 'RN', name: 'Río Negro' },
  { code: 'SAL', name: 'Salta' },
  { code: 'SJ', name: 'San Juan' },
  { code: 'SL', name: 'San Luis' },
  { code: 'SC', name: 'Santa Cruz' },
  { code: 'SF', name: 'Santa Fe' },
  { code: 'SDE', name: 'Santiago del Estero' },
  { code: 'TDF', name: 'Tierra del Fuego' },
  { code: 'TUC', name: 'Tucumán' },
];
