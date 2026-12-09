import type { PricingConfig } from "../../supabase/functions/_shared/pricing.ts";

export type CleaningType = keyof PricingConfig["cleaning"];
export const GLASS_TYPES = {
  standard: "Стандартные окна",
  panoramic: "Панорамные окна",
  standardWinter: "Стандартные окна зима",
  panoramicWinter: "Панорамные окна зима",
} as const;
export type GlassType = keyof typeof GLASS_TYPES;
const winterCleaningDiscount = 30;

export const CLEANING_LABELS: Record<CleaningType, string> = {
  wet: "Влажная уборка",
  general: "Генеральная уборка",
  repair: "После ремонта",
  facadeGeneral: "Фасадная генеральная с окнами",
  allInclusive: "Всё включено",
};

export function includesWindows(type: CleaningType): type is "facadeGeneral" | "allInclusive" {
  return type === "facadeGeneral" || type === "allInclusive";
}

export function cleaningTariff(pricing: PricingConfig, type: CleaningType, glassType: GlassType) {
  const tariff = pricing.cleaning[type];
  if ("rate" in tariff) return tariff;
  const panoramic = glassType === "panoramic" || glassType === "panoramicWinter";
  const winter = glassType === "standardWinter" || glassType === "panoramicWinter";
  const baseRate = panoramic ? tariff.panoramicRate : tariff.standardRate;
  return { rate: winter ? Math.max(0, baseRate - winterCleaningDiscount) : baseRate, minimum: tariff.minimum };
}

export function cleaningLabel(type: CleaningType, glassType: GlassType): string {
  return CLEANING_LABELS[type] + (includesWindows(type) ? ` (${GLASS_TYPES[glassType].toLocaleLowerCase("ru")})` : "");
}
