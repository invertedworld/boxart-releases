import type { FinishId, FoilId, StockId } from './types';

export interface StockDef {
  name: string;
  /** Colour of the unprinted board. */
  board: string;
  /** Multiplied into the printed colour; white for bleached stocks. */
  tint: string;
  /** Fibre texture strength multiplier. */
  fibre: number;
  /** Corrugation ridge pitch in mm, 0 for solid board. */
  flute: number;
  roughness: number;
}

export const STOCKS: Record<StockId, StockDef> = {
  sbs: { name: 'White folding board (SBS)', board: '#f4f3ef', tint: '#ffffff', fibre: 0.6, flute: 0, roughness: 0.8 },
  kraft: { name: 'Kraft board', board: '#b8916a', tint: '#c9a27a', fibre: 1.4, flute: 0, roughness: 0.92 },
  black: { name: 'Black board', board: '#1b1b1c', tint: '#ffffff', fibre: 0.8, flute: 0, roughness: 0.85 },
  'corrugated-white': { name: 'Corrugated, white liner', board: '#efeee8', tint: '#fbfaf6', fibre: 1.0, flute: 3.6, roughness: 0.88 },
  'corrugated-kraft': { name: 'Corrugated, kraft liner', board: '#b08a62', tint: '#c49d74', fibre: 1.5, flute: 3.6, roughness: 0.93 },
};

export interface FinishDef {
  name: string;
  /** Roughness of printed ink under the finish. */
  roughness: number;
  /** Clear coat layer strength 0..1 and its roughness. */
  clearcoat: number;
  clearcoatRoughness: number;
  sheen: number;
  /** Default for the Shine control when this finish is chosen. */
  shine: number;
}

export const FINISHES: Record<FinishId, FinishDef> = {
  'matte-varnish': { name: 'Matte varnish', roughness: 0.62, clearcoat: 0, clearcoatRoughness: 0.5, sheen: 0, shine: 0.15 },
  'gloss-varnish': { name: 'Gloss varnish', roughness: 0.4, clearcoat: 0.5, clearcoatRoughness: 0.12, sheen: 0, shine: 0.6 },
  'gloss-lam': { name: 'Gloss lamination', roughness: 0.45, clearcoat: 1, clearcoatRoughness: 0.03, sheen: 0, shine: 0.95 },
  'matte-lam': { name: 'Matte lamination', roughness: 0.6, clearcoat: 0.6, clearcoatRoughness: 0.5, sheen: 0, shine: 0.3 },
  'soft-touch': { name: 'Soft-touch lamination', roughness: 0.82, clearcoat: 0, clearcoatRoughness: 0.6, sheen: 0.35, shine: 0.05 },
  uncoated: { name: 'Uncoated', roughness: 0.9, clearcoat: 0, clearcoatRoughness: 0.6, sheen: 0, shine: 0 },
};

/**
 * Converts the shine setting (0 = flat matte, 1 = mirror-like gloss lamination) into the clear
 * coat over the print: its strength and its roughness.
 */
export function coatFromShine(shine: number): { clearcoat: number; roughness: number } {
  const s = Math.max(0, Math.min(1, shine));
  return { clearcoat: Math.min(1, s * 2.5), roughness: 0.6 - 0.58 * Math.pow(s, 0.6) };
}

/**
 * Roughness of the printed ink under the coating. A glossy varnish or laminate levels the surface,
 * so higher shine also smooths the ink beneath it, which sharpens its reflections.
 */
export function inkRoughness(base: number, shine: number) {
  const s = Math.max(0, Math.min(1, shine));
  return base * (1 - 0.8 * Math.pow(s, 1.5));
}

/**
 * Refractive index of the coated surface. Laminating films are somewhat denser than plain
 * varnish, so high shine raises the reflectance of the surface from about 4 % towards 8 %.
 */
export function coatedIor(shine: number) {
  const s = Math.max(0, Math.min(1, shine));
  return 1.5 + 0.3 * s * s;
}

export interface FoilDef {
  name: string;
  /** Metallic base colour (linear-ish sRGB hex). */
  color: string;
}

export const FOILS: Record<FoilId, FoilDef> = {
  gold: { name: 'Gold', color: '#f2c45a' },
  silver: { name: 'Silver', color: '#e6e8ea' },
  copper: { name: 'Copper', color: '#e8a07c' },
  rose: { name: 'Rose gold', color: '#efb7a2' },
  holo: { name: 'Holographic', color: '#d8dce6' },
};
