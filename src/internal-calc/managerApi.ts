import { normalizePricing, type CityCoefficients, type CityId, type DirectoryCity, type PricingConfig, type PricingSnapshot } from "../../supabase/functions/_shared/pricing";
import type { AcquisitionChannels } from "../../supabase/functions/_shared/acquisition";
export type { PricingConfig } from "../../supabase/functions/_shared/pricing";

export type CalendarEventPayload = AcquisitionChannels & {
  cityId: CityId;
  summary: string;
  description: string;
  location: string;
  startDateTime: string;
  endDateTime: string;
  timeZone: string;
  reminderPolicy: "order" | "none" | "followUp";
};

type ManagerResponse<T> = {
  ok: boolean;
  data?: T;
  error?: string;
};

const endpoint = import.meta.env.VITE_MANAGER_CALC_URL?.trim();

async function callManager<T>(pin: string, action: string, payload?: unknown): Promise<T> {
  if (!endpoint) {
    throw new Error("Интеграция Supabase ещё не настроена");
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-calc-pin": pin,
    },
    body: JSON.stringify({ action, payload }),
  });
  const result = (await response.json().catch(() => null)) as ManagerResponse<T> | null;
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || `Ошибка сервера (${response.status})`);
  }
  return result.data as T;
}

export async function loadPricing(pin: string, cityId: CityId): Promise<PricingConfig | null> {
  const pricing = await callManager<PricingConfig | null>(pin, "pricing.get", { cityId });
  return pricing ? normalizePricing(pricing) : null;
}

export const loadCityCoefficients = (pin: string) => callManager<CityCoefficients>(pin, "pricing.coefficients");
export const loadCityDirectory = (pin: string) => callManager<DirectoryCity[]>(pin, "cities.get");

export const loadPricingSettings = (pin: string, cityId: CityId) =>
  callManager<PricingSnapshot>(pin, "pricing.settings.get", { cityId });

export const saveCityPricing = (pin: string, adminPin: string, cityId: CityId, pricing: PricingConfig, expectedUpdatedAt: string | null) =>
  callManager<PricingSnapshot>(pin, "pricing.settings.save", { cityId, pricing, expectedUpdatedAt, adminPin });

export async function createCalendarEvent(pin: string, payload: CalendarEventPayload) {
  return callManager<{ id: string; htmlLink?: string }>(pin, "calendar.create", payload);
}

export type { AchievementsResult, Achievement } from "../../supabase/functions/_shared/achievements";

export const loadAchievements = (pin: string) =>
  callManager<import("../../supabase/functions/_shared/achievements").AchievementsResult>(pin, "achievements.get");
