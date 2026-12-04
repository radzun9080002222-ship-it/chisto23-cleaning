import { cityPriceCoefficients, normalizePricing, unknownCity, validateCityId, validatePricing, validatePricingCityId, type CityId, type DirectoryCity, type PricingSnapshot } from "../_shared/pricing.ts";
import { validateAcquisitionChannels, withAcquisitionChannels, type AcquisitionChannels } from "../_shared/acquisition.ts";
import { appendCreationDate, assertCalendarActionAllowed, calendarEventOptions, type CalendarReminderPolicy } from "../_shared/calendar.ts";
import { followUpSlot } from "../_shared/followUp.ts";
import { disableCalculatorReminders } from "../_shared/calendarMaintenance.ts";
import { computeAchievements, type AchievementsResult, type CalendarEventInput } from "../_shared/achievements.ts";

type CalendarPayload = AcquisitionChannels & {
  summary: string;
  description: string;
  location: string;
  startDateTime: string;
  endDateTime: string;
  timeZone: string;
  reminderPolicy: CalendarReminderPolicy;
  cityId?: CityId;
};

const jsonHeaders = { "content-type": "application/json; charset=utf-8" };

const allowedOrigins = (Deno.env.get("ALLOWED_ORIGINS") || "https://chisto23.ru,https://www.chisto23.ru,http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

function corsHeaders(origin: string | null) {
  const allowedOrigin = origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0];
  return {
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-headers": "authorization, apikey, content-type, x-calc-pin",
    "access-control-allow-methods": "POST, OPTIONS",
    "vary": "Origin",
  };
}

function response(origin: string | null, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...jsonHeaders, ...corsHeaders(origin), "cache-control": "no-store" },
  });
}

function base64Url(input: string | Uint8Array) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function privateKeyBytes(pem: string) {
  const encoded = pem
    .replace(/\\n/g, "\n")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s/g, "");
  const binary = atob(encoded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

async function getGoogleAccessToken(scope = CALENDAR_SCOPE) {
  const serviceAccountEmail = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  const privateKey = Deno.env.get("GOOGLE_PRIVATE_KEY");
  if (!serviceAccountEmail || !privateKey) {
    throw new Error("Google Calendar не настроен на сервере");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: serviceAccountEmail,
    scope,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    privateKeyBytes(privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) {
    console.error("Google token exchange failed", tokenResponse.status, tokenData.error);
    throw new Error("Google не выдал доступ к календарю");
  }
  return tokenData.access_token as string;
}

function cleanText(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

const legacyCityIds = new Map([["volgograd-volzhsky", "volzhsky"], ["saratov-engels", "saratov"]]);
const cityIdFor = (id: unknown) => typeof id === "string" ? legacyCityIds.get(id) ?? id : id;

function validateCalendarPayload(value: unknown, directory: DirectoryCity[]): CalendarPayload {
  const payload = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const explicitCity = cleanText(payload.description, 12000).match(/^Город:[ \t]*(.+)$/mi)?.[1]?.trim();
  const cityId = validateCityId(cityIdFor(payload.cityId
    ?? directory.find(city => city.label.toLowerCase() === explicitCity?.toLowerCase())?.id ?? "unknown"), directory);
  const city = directory.find(item => item.id === cityId)!;
  const result = {
    summary: cleanText(payload.summary, 180),
    description: cleanText(payload.description, 12000),
    location: cleanText(payload.location, 500),
    startDateTime: cleanText(payload.startDateTime, 30),
    endDateTime: cleanText(payload.endDateTime, 30),
    timeZone: city.timeZone,
    // Older deployed clients did not send a policy; keep ordinary orders working during rollout.
    reminderPolicy: payload.reminderPolicy === undefined ? "order" : payload.reminderPolicy,
    cityId,
    ...validateAcquisitionChannels(payload),
  };
  if (!result.summary || !result.description || !result.location || !result.startDateTime || !result.endDateTime || !result.timeZone) {
    throw new Error("Не заполнены обязательные данные события");
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(result.startDateTime) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(result.endDateTime)) {
    throw new Error("Некорректная дата события");
  }
  if (result.reminderPolicy !== "order" && result.reminderPolicy !== "none" && result.reminderPolicy !== "followUp") {
    throw new Error("Некорректный режим напоминаний");
  }
  assertCalendarActionAllowed(result.cityId, result.reminderPolicy);
  if (city.id !== "unknown" && !city.acceptsOrders) {
    throw new Error("Город сейчас не принимает заказы. Обновите список городов");
  }
  if (result.reminderPolicy === "followUp") {
    if (!result.cityId) throw new Error("Выберите город для следующего контакта");
    result.endDateTime = followUpSlot(result.startDateTime, result.timeZone).endDateTime;
  }
  return result;
}

function serviceConnection(path = "manager_calc_pricing") {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) throw new Error("Supabase не настроен");
  const headers: Record<string, string> = { apikey: serviceRoleKey };
  if (serviceRoleKey.startsWith("eyJ")) headers.authorization = `Bearer ${serviceRoleKey}`;
  return { url: `${supabaseUrl}/rest/v1/${path}`, headers };
}

async function getCityDirectory(): Promise<DirectoryCity[]> {
  const connection = serviceConnection("crm_city_directory");
  const result = await fetch(`${connection.url}?select=id,name,timezone,effective_status,accepts_orders&order=name`, {
    headers: connection.headers, signal: AbortSignal.timeout(6000),
  });
  if (!result.ok) throw new Error("Справочник городов временно недоступен");
  const rows = await result.json() as { id: string; name: string; timezone: string; effective_status: string; accepts_orders: boolean }[];
  return [unknownCity, ...rows.map(row => ({
    id: row.id, label: row.name, timeZone: row.timezone, status: row.effective_status, acceptsOrders: row.accepts_orders,
  }))];
}

async function readPricingRow(id: CityId | "default") {
  const connection = serviceConnection();
  const pricingResponse = await fetch(`${connection.url}?id=eq.${encodeURIComponent(id)}&select=data,updated_at&limit=1`, { headers: connection.headers });
  if (!pricingResponse.ok) throw new Error("Не удалось загрузить цены");
  const rows = await pricingResponse.json() as Array<{ data: unknown; updated_at: string }>;
  return rows[0] || null;
}

async function getPricing(cityId?: CityId) {
  const row = cityId ? await readPricingRow(cityId) : null;
  const fallback = row || await readPricingRow("default");
  return fallback ? normalizePricing(fallback.data) : null;
}

async function getCityCoefficients(cities: DirectoryCity[]) {
  const connection = serviceConnection();
  const result = await fetch(`${connection.url}?select=id,data&limit=1000`, { headers: connection.headers });
  if (!result.ok) throw new Error("Не удалось загрузить коэффициенты городов");
  return cityPriceCoefficients(await result.json(), cities);
}

async function getPricingSnapshot(cityId: CityId): Promise<PricingSnapshot> {
  const row = await readPricingRow(cityId);
  const fallback = row || await readPricingRow("default");
  if (!fallback) throw new Error("Общий прайс не настроен");
  return { pricing: normalizePricing(fallback.data), updatedAt: row?.updated_at || null, inherited: !row };
}

async function savePricing(payload: Record<string, unknown>, directory: DirectoryCity[]): Promise<PricingSnapshot> {
  const expectedPin = Deno.env.get("PRICING_ADMIN_PIN");
  if (!expectedPin || payload.adminPin !== expectedPin) throw new Error("Неверный PIN сохранения тарифов");
  const cityId = validatePricingCityId(cityIdFor(payload.cityId), directory);
  const pricing = validatePricing(payload.pricing);
  const revision = payload.expectedUpdatedAt;
  if (revision !== null && (typeof revision !== "string" || revision.length > 64 || !Number.isFinite(Date.parse(revision)))) {
    throw new Error("Загрузите тарифы заново перед сохранением");
  }
  const connection = serviceConnection();
  const updatedAt = new Date().toISOString();
  // A conditional update or unique insert prevents overwriting another manager's changes.
  const url = revision === null ? connection.url : `${connection.url}?id=eq.${encodeURIComponent(cityId)}&updated_at=eq.${encodeURIComponent(revision as string)}`;
  const savedResponse = await fetch(url, {
    method: revision === null ? "POST" : "PATCH",
    headers: { ...connection.headers, "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify({ ...(revision === null ? { id: cityId } : {}), data: pricing, updated_at: updatedAt }),
  });
  if (savedResponse.status === 409) throw new Error("Прайс уже изменён в другой вкладке. Загрузите свежие цены");
  if (!savedResponse.ok) throw new Error("Не удалось сохранить тарифы в Supabase");
  const rows = await savedResponse.json() as Array<{ data: unknown; updated_at: string }>;
  if (!rows.length) throw new Error("Прайс уже изменён в другой вкладке. Загрузите свежие цены");
  return { pricing: validatePricing(rows[0].data), updatedAt: rows[0].updated_at, inherited: false };
}

async function createGoogleCalendarEvent(payloadValue: unknown) {
  const payload = validateCalendarPayload(payloadValue, await getCityDirectory());
  const createdAt = new Date();
  const calendarId = Deno.env.get("GOOGLE_CALENDAR_ID");
  if (!calendarId) throw new Error("Календарь не настроен на сервере");
  const accessToken = await getGoogleAccessToken();
  const eventResponse = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=none`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        summary: payload.summary,
        description: appendCreationDate(withAcquisitionChannels(payload.description, payload), createdAt, payload.timeZone),
        extendedProperties: { private: { source: "vershina-manager-calc", kind: payload.reminderPolicy, createdAt: createdAt.toISOString(), cityId: payload.cityId ?? "unknown", advertisingChannel: payload.advertisingChannel, intakeChannel: payload.intakeChannel } },
        location: payload.location,
        ...calendarEventOptions(payload.reminderPolicy, Deno.env.get("GOOGLE_CALENDAR_COLOR_ID") || "7"),
        start: { dateTime: payload.startDateTime, timeZone: payload.timeZone },
        end: { dateTime: payload.endDateTime, timeZone: payload.timeZone },
      }),
    },
  );
  const event = await eventResponse.json();
  if (!eventResponse.ok) {
    console.error("Calendar event creation failed", eventResponse.status, event.error?.status);
    throw new Error("Google Calendar отклонил событие");
  }
  return { id: event.id as string, htmlLink: event.htmlLink as string | undefined };
}

async function removeOldReminders(payload: Record<string, unknown>) {
  const adminPin = Deno.env.get("PRICING_ADMIN_PIN");
  if (!adminPin || payload.adminPin !== adminPin) throw new Error("Неверный PIN администратора");
  const calendarId = Deno.env.get("GOOGLE_CALENDAR_ID");
  if (!calendarId) throw new Error("Календарь не настроен на сервере");
  return disableCalculatorReminders(fetch, calendarId, await getGoogleAccessToken(), payload.apply === true);
}

async function fetchCalendarEvents(calendarId: string, accessToken: string) {
  const events: CalendarEventInput[] = [];
  const timeMax = new Date(Date.now() + 120 * 86400000).toISOString();
  let pageToken = "";
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({
      timeMin: "2026-07-01T00:00:00Z", timeMax, singleEvents: "true", orderBy: "startTime", maxResults: "2500",
      fields: "items(id,status,eventType,summary,description,location,created,start),nextPageToken",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const result = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const data = await result.json();
    if (!result.ok) {
      console.error("Calendar list failed", result.status, data.error?.status);
      throw new Error("Не удалось прочитать календарь");
    }
    events.push(...(data.items || []));
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return events;
}

async function fetchSheetRows(accessToken: string) {
  // ID таблицы «Вершина деятельность» не секрет: доступ к ней есть только у владельца и service account.
  const sheetId = Deno.env.get("GOOGLE_SHEET_ID") || "1ey9GDuVRXo2tqu_UVbSdSUdUZN_-3rezQR2jHPNAMrM";
  const range = Deno.env.get("GOOGLE_SHEET_RANGE") || "A:H";
  const result = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!result.ok) {
    // Таблица не расшарена на service account — считаем деньги по календарю.
    console.error("Sheet read failed", result.status);
    return null;
  }
  const data = await result.json() as { values?: string[][] };
  return data.values || null;
}

let achievementsCache: { at: number; data: AchievementsResult } | null = null;

async function getAchievements() {
  if (achievementsCache && Date.now() - achievementsCache.at < 60_000) return achievementsCache.data;
  const calendarId = Deno.env.get("GOOGLE_CALENDAR_ID");
  if (!calendarId) throw new Error("Календарь не настроен на сервере");
  const accessToken = await getGoogleAccessToken(`${CALENDAR_SCOPE} ${SHEETS_SCOPE}`);
  const [events, sheetRows] = await Promise.all([fetchCalendarEvents(calendarId, accessToken), fetchSheetRows(accessToken)]);
  const data = computeAchievements({ events, sheetRows });
  achievementsCache = { at: Date.now(), data };
  return data;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (request.method !== "POST") return response(origin, 405, { ok: false, error: "Метод не поддерживается" });
  if (origin && !allowedOrigins.includes(origin)) return response(origin, 403, { ok: false, error: "Источник запроса запрещён" });

  const expectedPin = Deno.env.get("CALC_PIN");
  const providedPin = request.headers.get("x-calc-pin");
  if (!expectedPin || providedPin !== expectedPin) return response(origin, 401, { ok: false, error: "Неверный PIN-код" });

  try {
    const body = await request.json() as { action?: string; payload?: unknown };
    const payload = (body.payload && typeof body.payload === "object" ? body.payload : {}) as Record<string, unknown>;
    if (body.action === "cities.get") return response(origin, 200, { ok: true, data: await getCityDirectory() });
    if (body.action === "pricing.get") return response(origin, 200, { ok: true, data: await getPricing(payload.cityId === undefined ? undefined : validateCityId(cityIdFor(payload.cityId), await getCityDirectory())) });
    if (body.action === "pricing.coefficients") return response(origin, 200, { ok: true, data: await getCityCoefficients(await getCityDirectory()) });
    if (body.action === "pricing.settings.get") return response(origin, 200, { ok: true, data: await getPricingSnapshot(validatePricingCityId(cityIdFor(payload.cityId), await getCityDirectory())) });
    if (body.action === "pricing.settings.save") return response(origin, 200, { ok: true, data: await savePricing(payload, await getCityDirectory()) });
    if (body.action === "calendar.create") {
      achievementsCache = null;
      return response(origin, 200, { ok: true, data: await createGoogleCalendarEvent(body.payload) });
    }
    if (body.action === "achievements.get") return response(origin, 200, { ok: true, data: await getAchievements() });
    if (body.action === "calendar.reminders.disable") return response(origin, 200, { ok: true, data: await removeOldReminders(payload) });
    return response(origin, 400, { ok: false, error: "Неизвестное действие" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Внутренняя ошибка";
    console.error("manager-calc error", message);
    return response(origin, 400, { ok: false, error: message });
  }
});
