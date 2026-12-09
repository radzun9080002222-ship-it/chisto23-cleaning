import test from "node:test";
import assert from "node:assert/strict";
import { CITIES, PRICING_GROUPS, cityPriceCoefficients, cityPriceLabel, normalizePricing, validateCityId, validatePricingCityId, validatePricing, setPrice } from "../supabase/functions/_shared/pricing.ts";
import { appendCreationDate, assertCalendarActionAllowed, calendarReminderSettings, calendarEventOptions, isCalculatorEvent } from "../supabase/functions/_shared/calendar.ts";
import { disableCalculatorReminders } from "../supabase/functions/_shared/calendarMaintenance.ts";
import { followUpSlot, localCalendarTime } from "../supabase/functions/_shared/followUp.ts";
import { calculateDefaultExpenses } from "../src/internal-calc/expenses.ts";
import { calculateOrderTotal, calculateClientPrice } from "../src/internal-calc/orderTotal.ts";
import { buildBrigadierEstimate, buildOrderSummary } from "../src/internal-calc/estimateText.ts";
import { ADVERTISING_CHANNELS, INTAKE_CHANNELS, hasAcquisitionChannels, validateAcquisitionChannels, withAcquisitionChannels } from "../supabase/functions/_shared/acquisition.ts";
import { CLEANING_LABELS, cleaningTariff, cleaningLabel, includesWindows } from "../src/internal-calc/cleaning.ts";
import { buildWindowLines } from "../src/internal-calc/windows.ts";

test("Окна: единый тариф, ручная панорама, наклейки за створку и отдельная плёнка", () => {
  const items = [{ id: "standard", label: "Стандартная створка" }, { id: "panoramic", label: "Панорамная створка" }];
  const prices = { standard: { usual: 500, repair: 750 }, panoramic: { usual: 1000, repair: 1500 } };
  const counts = { standard: 2, panoramic: 1 };
  const options = { panoramicPrice: 1200, film: false, stickers: false, stickerPrice: 300 };
  const ordinary = buildWindowLines(items, counts, prices, options);
  assert.deepEqual(ordinary.map((line) => line.sum), [1000, 1200]);
  const stickers = buildWindowLines(items, counts, prices, { ...options, stickers: true });
  assert.deepEqual(stickers.map((line) => line.sum), [1000, 1200, 900]);
  assert.match(stickers[2].label, /С наклейками: 3 шт. × 300 ₽/);
  const film = buildWindowLines(items, counts, prices, { ...options, film: true, stickers: true });
  assert.deepEqual(film.map((line) => line.sum), [2000, 2400, 900], "Плёнка не удваивает отдельную доплату за наклейки");
  const winter = buildWindowLines(items, counts, prices, { ...options, winter: true, stickers: true });
  assert.deepEqual(winter.map((line) => line.sum), [650, 780, 900]);
  assert.match(winter[0].label, /Стандартная створка × 2/);
  const winterWithFilm = buildWindowLines(items, counts, prices, { ...options, winter: true, film: true, stickers: true });
  assert.deepEqual(winterWithFilm.map((line) => line.sum), [1300, 1560, 900]);
  assert.deepEqual(buildWindowLines(items, {}, prices, { ...options, stickers: true }), []);
  const free = buildWindowLines(items, counts, prices, { ...options, stickers: true, stickerPrice: 0 });
  assert.equal(free[2].sum, 0);
  assert.match(buildBrigadierEstimate(free.map((line) => line.label).join("\n"), "ИТОГО: 6000 ₽", "", 3900), /С наклейками/);
  assert.equal(buildWindowLines(items, counts, prices, { ...options, stickers: true, stickerPrice: 100.5 })[2].sum, 301.5);
});

test("Новая уборка с окнами: ставки, остекление, название и общий минимум", () => {
  const tariffs = { cleaning: {
    wet: { rate: 150, minimum: 6000 }, general: { rate: 230, minimum: 6000 },
    repair: { rate: 280, minimum: 6000 },
    facadeGeneral: { standardRate: 370, panoramicRate: 450, minimum: 6000 },
    allInclusive: { standardRate: 410, panoramicRate: 500, minimum: 6000 },
  } };
  assert.deepEqual(Object.keys(CLEANING_LABELS), ["wet", "general", "repair", "facadeGeneral", "allInclusive"]);
  for (const [type, glass, rate] of [
    ["wet", "standard", 150], ["wet", "standardWinter", 150], ["general", "standard", 230], ["repair", "standard", 280],
    ["facadeGeneral", "standard", 370], ["facadeGeneral", "panoramic", 450],
    ["facadeGeneral", "standardWinter", 340], ["facadeGeneral", "panoramicWinter", 420],
    ["allInclusive", "standard", 410], ["allInclusive", "panoramic", 500],
    ["allInclusive", "standardWinter", 380], ["allInclusive", "panoramicWinter", 470],
  ]) {
    const tariff = cleaningTariff(tariffs, type, glass);
    assert.equal(tariff.rate, rate);
    assert.equal(calculateOrderTotal([{ sum: 60 * tariff.rate }], tariff.minimum, true).total, 60 * rate);
    assert.equal(calculateOrderTotal([{ sum: 10 * tariff.rate }], tariff.minimum, true).total, 6000);
  }
  assert.equal(includesWindows("general"), false);
  assert.equal(includesWindows("facadeGeneral"), true);
  assert.equal(includesWindows("allInclusive"), true);
  assert.equal(cleaningLabel("facadeGeneral", "panoramic"), "Фасадная генеральная с окнами (панорамные окна)");
  assert.equal(cleaningLabel("allInclusive", "standardWinter"), "Всё включено (стандартные окна зима)");
  assert.equal(cleaningLabel("wet", "panoramic"), "Влажная уборка");
});

test("Коэффициенты городов считаются по сохранённой генеральной, подписи не меняют названия в данных", () => {
  const rows = [
    { id: "default", data: { cleaning: { general: { rate: 230 } } } },
    { id: "balashikha", data: { cleaning: { general: { rate: 300 } } } },
    { id: "novy-urengoy", data: { cleaning: { general: { rate: 280 } } } },
    { id: "salekhard", data: { cleaning: { general: { rate: 280 } } } },
  ];
  const coefficients = cityPriceCoefficients(rows);
  assert.equal(coefficients.tula, 1);
  assert.equal(coefficients.balashikha, 300 / 230);
  assert.equal(coefficients["novy-urengoy"], 280 / 230);
  const label = (id) => cityPriceLabel(CITIES.find((city) => city.id === id), coefficients);
  assert.equal(label("tula"), "Тула ×1");
  assert.equal(label("balashikha"), "Балашиха ≈×1,3");
  assert.equal(label("salekhard"), "Салехард ≈×1,22");
  assert.equal(label("unknown"), "Не определен");
  assert.equal(CITIES.find((city) => city.id === "tula").label, "Тула");
  assert.throws(() => cityPriceCoefficients([]));
  assert.throws(() => cityPriceCoefficients([{ id: "default", data: { cleaning: { general: { rate: 0 } } } }]));
});

test("Минимум 6000 ₽ действует на прайс, ручная цена переопределяет его", () => {
  for (const hasCleaning of [true, false]) {
    assert.deepEqual(calculateOrderTotal([{ sum: 1500 }], 6000, hasCleaning), { subtotal: 1500, total: 6000, minimumAdjustment: 4500 });
    assert.equal(calculateOrderTotal([{ sum: 4500 }, { sum: 2000 }], 6000, hasCleaning).total, 6500);
  }
  const priceListTotal = calculateOrderTotal([{ sum: 6000 }], 6000, false).total;
  for (const manualPrice of [0, 1000, 5000, 5000.5, 6000, 9000]) {
    const clientPrice = calculateClientPrice(manualPrice, priceListTotal);
    assert.equal(clientPrice, manualPrice);
  }
  const discountedPrice = calculateClientPrice(5000, priceListTotal);
  assert.equal(calculateDefaultExpenses(discountedPrice), 3300);
  assert.equal(discountedPrice - calculateDefaultExpenses(discountedPrice), 1700);
  assert.equal(calculateClientPrice(null, priceListTotal), 6000);
  assert.equal(calculateClientPrice(9000, 15000), 9000);
  assert.equal(calculateClientPrice(null, 15000), 15000);
  assert.equal(calculateClientPrice(null, 0), 0);
  assert.equal(calculateOrderTotal([], 6000, true).total, 0);
});

test("Оба канала обязательны, допустимы только варианты из списков", () => {
  assert.deepEqual(ADVERTISING_CHANNELS, ["Яндекс Директ", "Яндекс Услуги", "Авито", "Повторный клиент"]);
  assert.deepEqual(INTAKE_CHANNELS, ["Телефон", "Max", "Telegram", "WhatsUp", "Авито"]);
  for (const advertisingChannel of ADVERTISING_CHANNELS) for (const intakeChannel of INTAKE_CHANNELS) {
    const channels = { advertisingChannel, intakeChannel };
    assert.equal(hasAcquisitionChannels(channels), true);
    assert.deepEqual(validateAcquisitionChannels(channels), channels);
    const original = "Данные клиента:\nПодъезд: 2\nРекламный канал: устаревшее значение\nКанал поступления: устаревшее значение\nДополнительно: тест";
    const description = withAcquisitionChannels(original, channels);
    assert.ok(description.includes(`Рекламный канал: ${advertisingChannel}\nКанал поступления: ${intakeChannel}`));
    assert.ok(description.endsWith("Дополнительно: тест"));
    assert.equal(withAcquisitionChannels(description, channels), description);
  }
  for (const channels of [{}, { advertisingChannel: "Авито" }, { intakeChannel: "Телефон" }, { advertisingChannel: "", intakeChannel: "" }, { advertisingChannel: "Другое", intakeChannel: "Телефон" }, { advertisingChannel: "Авито", intakeChannel: "Другое" }]) {
    assert.equal(hasAcquisitionChannels(channels), false);
    assert.throws(() => validateAcquisitionChannels(channels), /рекламный канал и канал поступления/);
  }
  assert.equal(withAcquisitionChannels("Смета", { advertisingChannel: "Авито", intakeChannel: "Телефон" }), "Смета\nРекламный канал: Авито\nКанал поступления: Телефон");
});

test("Все типы событий создаются без напоминаний", () => {
  for (const policy of ["order", "none", "followUp"]) {
    assert.deepEqual(calendarReminderSettings(policy), { useDefault: false, overrides: [] });
  }
  assert.doesNotThrow(() => assertCalendarActionAllowed("unknown", "none"));
  assert.throws(() => assertCalendarActionAllowed("unknown", "order"), /только действие «Узнавали цену»/);
  assert.doesNotThrow(() => assertCalendarActionAllowed("sochi", "order"));
});

test("Следующий контакт: 15 минут, жёлтый, свободное время, без напоминаний", () => {
  assert.deepEqual(calendarEventOptions("followUp", "7"), {
    colorId: "5", transparency: "transparent",
    reminders: { useDefault: false, overrides: [] },
  });
  assert.equal(calendarEventOptions("order", "2").colorId, "2");
  assert.equal(calendarEventOptions("order").transparency, "opaque");
  const now = new Date("2026-10-18T10:00:00Z");
  assert.equal(localCalendarTime(now, "Europe/Moscow"), "2026-10-18T13:00:00");
  assert.equal(localCalendarTime(now, "Asia/Yekaterinburg"), "2026-10-18T15:00:00");
  assert.deepEqual(followUpSlot("2026-12-31T23:50:00", "Europe/Moscow", now), {
    startDateTime: "2026-12-31T23:50:00", endDateTime: "2027-01-01T00:05:00",
  });
  for (const invalid of ["2026-02-30T10:00:00", "2026-10-18T25:00:00", "", "2026-10-18T13:00:00"]) {
    assert.throws(() => followUpSlot(invalid, "Europe/Moscow", now));
  }
  assert.throws(() => followUpSlot("2026-10-18T14:00:00", "Asia/Yekaterinburg", now), /будущее/);
  assert.throws(() => assertCalendarActionAllowed("unknown", "followUp"));
});

test("Заголовок соответствует окнам, химчистке и смешанному заказу", () => {
  const selection = { area: 0, cleaningLabel: "Генеральная уборка", hasWindows: false, hasDry: false, hasOther: false };
  assert.equal(buildOrderSummary({ ...selection, hasWindows: true }), "Мойка окон");
  assert.equal(buildOrderSummary({ ...selection, hasDry: true }), "Химчистка мебели");
  assert.equal(buildOrderSummary({ ...selection, hasOther: true }), "Дополнительные услуги");
  assert.equal(buildOrderSummary({ ...selection, hasWindows: true, hasDry: true }), "Мойка окон + Химчистка мебели");
  assert.equal(buildOrderSummary({ ...selection, area: 60, hasWindows: true }), "Генеральная уборка, 60 м² + Мойка окон");
});

test("Полная смета бригадиру заканчивается фактическим значением поля расходов", () => {
  const rows = "• Влажная уборка, 60 м² × 160 ₽ — 9 600 ₽";
  const client = "Город: Липецк\nИмя: Тест\nТелефон: +70000000000\nАдрес: Тест\nПодъезд: 2";
  const automatic = buildBrigadierEstimate(rows, "ИТОГО: 9 600 ₽", client, calculateDefaultExpenses(9600));
  assert.ok(automatic.includes(rows));
  assert.ok(automatic.includes(client));
  assert.ok(automatic.includes("ИТОГО: 9 600 ₽"));
  assert.match(automatic, /Елена, ваши 6\s200 рублей$/);
  assert.match(buildBrigadierEstimate(rows, "ИТОГО: 9 600 ₽", client, 5100), /Елена, ваши 5\s100 рублей$/);
  assert.ok(!automatic.includes("Цену фиксируем"));
});

test("Дата создания добавляется последней строкой в часовом поясе города", () => {
  const description = "Расчёт стоимости уборки «Вершина»\n\nИТОГО: 10000 ₽";
  const result = appendCreationDate(description, new Date("2026-10-24T22:05:00Z"), "Europe/Moscow");
  assert.ok(result.startsWith(description + "\n\nДата создания: "));
  assert.match(result.split("\n").at(-1), /25 октября 2026 \(воскресенье\), 1:05$/);
});

test("Отключение старых напоминаний затрагивает только события калькулятора", async () => {
  const events = [
    { id: "order", etag: '"v1"', description: "Расчёт стоимости уборки «Вершина»\nСмета", reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 60 }] } },
    { id: "inquiry", etag: '"v2"', description: "Статистика конверсий: узнавали цену", reminders: { useDefault: false, overrides: [] } },
    { id: "followUp", etag: '"v3"', description: "Следующий контакт — заказ ещё не подтверждён", reminders: { useDefault: true } },
    { id: "manual", etag: '"v4"', description: "Личная встреча", reminders: { useDefault: true } },
    { id: "deleted", status: "cancelled", etag: '"v5"', extendedProperties: { private: { source: "vershina-manager-calc" } } },
  ];
  const patches = [];
  const request = async (input, options = {}) => {
    const url = new URL(input);
    if (options.method !== "PATCH") return Response.json({ items: events });
    assert.equal(url.searchParams.get("sendUpdates"), "none");
    const event = events.find((item) => url.pathname.endsWith(`/${item.id}`));
    assert.equal(options.headers["if-match"], event.etag);
    const body = JSON.parse(options.body);
    assert.deepEqual(body, { reminders: { useDefault: false, overrides: [] } });
    patches.push(event.id);
    event.reminders = body.reminders;
    return Response.json({ id: event.id });
  };
  assert.equal((await disableCalculatorReminders(request, "test", "test")).needingUpdate, 2);
  assert.equal(patches.length, 0, "Предпросмотр ничего не меняет");
  const applied = await disableCalculatorReminders(request, "test", "test", true);
  assert.equal(applied.updated, 2);
  assert.equal(applied.remaining, 0);
  assert.deepEqual(patches, ["order", "followUp"]);
  assert.equal((await disableCalculatorReminders(request, "test", "test")).needingUpdate, 0);
  assert.equal(isCalculatorEvent({ id: "manual", description: "Скопировал текст: Расчёт стоимости уборки «Вершина»" }), false);
});

test("Расходы по умолчанию — 65% цены клиента с округлением до 100 ₽", () => {
  assert.equal(calculateDefaultExpenses(0), 0);
  assert.equal(calculateDefaultExpenses(10000), 6500);
  assert.equal(calculateDefaultExpenses(12345), 8000);
  assert.equal(calculateDefaultExpenses(17800), 11600);
});

test("Минимум применяется один раз к общей сумме услуг", () => {
  // The user's example: 37 m² × 280 ₽, plus 9 700 ₽ of services.
  assert.deepEqual(calculateOrderTotal([{ sum: 37 * 280 }, { sum: 9700 }], 12000, true), {
    subtotal: 20060, total: 20060, minimumAdjustment: 0,
  });
  assert.deepEqual(calculateOrderTotal([{ sum: 5000 }, { sum: 2000 }], 12000, true), {
    subtotal: 7000, total: 12000, minimumAdjustment: 5000,
  });
  assert.equal(calculateOrderTotal([{ sum: 10000 }, { sum: 2000 }], 12000, true).minimumAdjustment, 0);
  assert.equal(calculateOrderTotal([{ sum: 2000 }], 12000, false).total, 6000);
  assert.equal(calculateOrderTotal([], 12000, false).total, 0);
  assert.equal(calculateOrderTotal([{ sum: 37 * 280 * 2 }, { sum: 1000 }], 12000, true).total, 21720);
  assert.equal(calculateOrderTotal([{ sum: 1000 }, { sum: 2500 }, { sum: 1500 }], 6000, true).total, 6000);
  assert.equal(calculateOrderTotal([{ sum: 1000 }], 0, true).total, 6000);
});

const fixture = {};
for (const group of PRICING_GROUPS) for (const field of group.fields) setPrice(fixture, field.path, field.path.at(-1) === "minimum" ? 6000 : 100);
const pricing = validatePricing(fixture);

test("Один тариф окон сохраняется для обычной мойки и после ремонта", () => {
  const legacy = structuredClone(pricing);
  legacy.windows.standard.repair = 1500;
  legacy.windows.standard.usual = 500;
  assert.deepEqual(normalizePricing(legacy).windows.standard, { usual: 500, repair: 500 });
  assert.deepEqual(validatePricing(legacy).windows.standard, { usual: 500, repair: 500 });
  assert.equal(legacy.windows.standard.repair, 1500, "Исходный объект не мутирует");
});

test("Чтение старого прайса добавляет фасадную уборку, сохранение неполного прайса запрещено", () => {
  const legacy = structuredClone(pricing);
  delete legacy.cleaning.facadeGeneral;
  legacy.cleaning.general.rate = 280;
  const normalized = normalizePricing(legacy);
  assert.deepEqual(normalized.cleaning.facadeGeneral, { standardRate: 450, panoramicRate: 550, minimum: 6000 });
  assert.equal(legacy.cleaning.facadeGeneral, undefined);
  assert.throws(() => validatePricing(legacy));
  const lowMinimum = structuredClone(pricing);
  lowMinimum.cleaning.general.minimum = 5999;
  assert.throws(() => validatePricing(lowMinimum), /6000/);
});

test("49 настроек тарифов, города, округление и совместимость старого прайса", () => {
  assert.equal(PRICING_GROUPS.flatMap((group) => group.fields).length, 49);
  for (const city of CITIES) assert.equal(validateCityId(city.id), city.id);
  assert.equal(CITIES[0].id, "unknown");
  const labels = CITIES.slice(1).map((city) => city.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, "ru")));
  assert.deepEqual(CITIES.find((city) => city.id === "kursk"), { id: "kursk", label: "Курск", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "stavropol"), { id: "stavropol", label: "Ставрополь", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "penza"), { id: "penza", label: "Пенза", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "yoshkar-ola"), { id: "yoshkar-ola", label: "Йошкар-Ола", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "naberezhnye-chelny"), { id: "naberezhnye-chelny", label: "Набережные Челны", timeZone: "Europe/Moscow" });
  for (const [id, label] of [["arkhangelsk", "Архангельск"], ["murmansk", "Мурманск"], ["severodvinsk", "Северодвинск"]]) {
    assert.deepEqual(CITIES.find((city) => city.id === id), { id, label, timeZone: "Europe/Moscow" });
    assert.equal(validatePricingCityId(id), id);
  }
  for (const [id, label, timeZone] of [["saratov", "Саратов", "Europe/Saratov"], ["saratov-engels", "Саратов (Энгельс)", "Europe/Saratov"], ["volgograd-volzhsky", "Волгоград (Волжский)", "Europe/Moscow"]]) {
    assert.deepEqual(CITIES.find((city) => city.id === id), { id, label, timeZone });
    assert.equal(validatePricingCityId(id), id);
  }
  assert.equal(localCalendarTime(new Date("2026-11-18T06:00:00Z"), "Europe/Saratov"), "2026-11-18T10:00:00");
  assert.throws(() => validateCityId("moscow"));
  assert.deepEqual(CITIES.find((city) => city.id === "tula"), { id: "tula", label: "Тула", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "kazan"), { id: "kazan", label: "Казань", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "volgograd"), { id: "volgograd", label: "Волгоград", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "kaluga"), { id: "kaluga", label: "Калуга", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "balashikha"), { id: "balashikha", label: "Балашиха", timeZone: "Europe/Moscow" });
  assert.deepEqual(CITIES.find((city) => city.id === "unknown"), { id: "unknown", label: "Не определен", timeZone: "Europe/Moscow" });
  assert.throws(() => validatePricingCityId("unknown"), /отдельный прайс не настраивается/);
  assert.throws(() => validateCityId("default"));
  const input = structuredClone(pricing);
  input.cleaning.wet.rate = 123.456;
  delete input.special.kitchen;
  delete input.special.cabinet;
  input.unknown = "discard";
  const validated = validatePricing(input);
  assert.equal(validated.cleaning.wet.rate, 123.46);
  assert.equal(validated.special.kitchen, 6000);
  assert.equal(validated.special.cabinet, 1000);
  assert.equal(validated.unknown, undefined);
  for (const invalid of [-1, Infinity, NaN, 10000001, "100", null, undefined]) {
    const bad = structuredClone(pricing); bad.cleaning.wet.rate = invalid;
    assert.throws(() => validatePricing(bad));
  }
  assert.throws(() => validatePricing({}));
});

test("API: PIN, изоляция городов, создание, обновление, конфликт, копирование", async () => {
  let handler;
  const keyPair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const testPrivateKey = Buffer.from(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)).toString("base64");
  const calendarEvents = [];
  const originalFetch = globalThis.fetch, originalDeno = globalThis.Deno;
  const rows = new Map([["default", { data: structuredClone(pricing), updated_at: "2026-01-01T00:00:00.000Z" }]]);
  const directory = [
    ...CITIES.filter(({ id }) => !["unknown", "saratov-engels", "volgograd-volzhsky"].includes(id)),
    { id: "saratov", label: "Саратов", timeZone: "Europe/Saratov" },
    { id: "volzhsky", label: "Волжский", timeZone: "Europe/Moscow" },
    { id: "new-city", label: "Тестовый город", timeZone: "Asia/Omsk" },
  ].map(({ id, label, timeZone }) => ({
    id, name: label, timezone: timeZone, effective_status: id === "penza" ? "paused" : "active", accepts_orders: id !== "penza",
  }));
  globalThis.Deno = {
    env: { get: (key) => ({ CALC_PIN: "test-pin", PRICING_ADMIN_PIN: "test-pin", SUPABASE_URL: "https://test.invalid", SUPABASE_SERVICE_ROLE_KEY: "test-key", GOOGLE_SERVICE_ACCOUNT_EMAIL: "test@example.invalid", GOOGLE_PRIVATE_KEY: testPrivateKey, GOOGLE_CALENDAR_ID: "test-calendar" })[key] },
    serve: (callback) => { handler = callback; },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input), method = options.method || "GET";
    if (url.origin === "https://oauth2.googleapis.com") return Response.json({ access_token: "mock-token" });
    if (url.origin === "https://www.googleapis.com") {
      assert.equal(url.pathname, "/calendar/v3/calendars/test-calendar/events");
      assert.equal(options.headers.authorization, "Bearer mock-token");
      calendarEvents.push(JSON.parse(options.body));
      return Response.json({ id: "mock-event", htmlLink: "https://calendar.google.com/calendar/event?eid=mock" });
    }
    assert.equal(url.origin, "https://test.invalid");
    assert.equal(options.headers.apikey, "test-key");
    if (url.pathname === "/rest/v1/crm_city_directory") return Response.json(directory);
    const id = url.searchParams.get("id")?.slice(3);
    if (method === "GET") return Response.json(id === undefined ? [...rows].map(([id, row]) => ({ id, ...row })) : rows.has(id) ? [rows.get(id)] : []);
    const body = JSON.parse(options.body);
    if (method === "POST") {
      if (rows.has(body.id)) return Response.json({}, { status: 409 });
      const row = { data: body.data, updated_at: body.updated_at };
      rows.set(body.id, row); return Response.json([row]);
    }
    assert.equal(method, "PATCH");
    if (!rows.has(id) || rows.get(id).updated_at !== url.searchParams.get("updated_at")?.slice(3)) return Response.json([]);
    rows.set(id, { data: body.data, updated_at: body.updated_at }); return Response.json([rows.get(id)]);
  };
  try {
    await import("../supabase/functions/manager-calc/index.ts");
    const request = async (action, payload, { pin = "test-pin", origin = "https://chisto23.ru" } = {}) => {
      const result = await handler(new Request("https://function.invalid", { method: "POST", headers: { "content-type": "application/json", "x-calc-pin": pin, origin }, body: JSON.stringify({ action, payload }) }));
      return { status: result.status, ...await result.json() };
    };
    assert.equal((await request("pricing.get", undefined, { pin: "wrong" })).status, 401);
    assert.equal((await request("cities.get", undefined, { pin: "wrong" })).status, 401);
    const cities = (await request("cities.get")).data;
    assert.equal(cities.find(city => city.id === "new-city").acceptsOrders, true);
    assert.equal(cities.find(city => city.id === "penza").acceptsOrders, false);
    assert.equal((await request("pricing.get", undefined, { origin: "https://evil.invalid" })).status, 403);
    assert.deepEqual((await request("pricing.get")).data, pricing);
    const initialCoefficients = await request("pricing.coefficients");
    assert.equal(initialCoefficients.status, 200);
    assert.equal(initialCoefficients.data.tula, 1);
    assert.equal((await request("pricing.coefficients", undefined, { pin: "wrong" })).status, 401);
    const inherited = (await request("pricing.settings.get", { cityId: "lipetsk" })).data;
    assert.equal(inherited.inherited, true); assert.equal(inherited.updatedAt, null);
    assert.deepEqual(inherited.pricing, pricing);
    const tula = (await request("pricing.settings.get", { cityId: "tula" })).data;
    assert.equal(tula.inherited, true); assert.equal(tula.updatedAt, null);
    assert.deepEqual(tula.pricing, pricing);
    const kazan = (await request("pricing.settings.get", { cityId: "kazan" })).data;
    assert.equal(kazan.inherited, true); assert.equal(kazan.updatedAt, null);
    assert.deepEqual(kazan.pricing, pricing);
    for (const cityId of ["volgograd", "kaluga", "balashikha", "tver", "kirov", "cheboksary", "kursk", "stavropol", "penza", "yoshkar-ola", "naberezhnye-chelny", "arkhangelsk", "murmansk", "severodvinsk", "saratov", "saratov-engels", "volgograd-volzhsky"]) {
      const city = (await request("pricing.settings.get", { cityId })).data;
      assert.equal(city.inherited, true); assert.equal(city.updatedAt, null);
      assert.deepEqual(city.pricing, pricing);
      assert.deepEqual((await request("pricing.get", { cityId })).data, pricing);
      const canonicalId = cityId === "saratov-engels" ? "saratov" : cityId === "volgograd-volzhsky" ? "volzhsky" : cityId;
      assert.equal(initialCoefficients.data[canonicalId], 1);
    }
    assert.equal((await request("pricing.get", { cityId: "moscow" })).status, 400);
    assert.equal((await request("pricing.settings.get", { cityId: "moscow" })).status, 400);
    const payload = { cityId: "lipetsk", adminPin: "test-pin", pricing: structuredClone(pricing), expectedUpdatedAt: null };
    assert.equal((await request("pricing.settings.save", { ...payload, adminPin: "wrong" })).status, 400);
    assert.equal((await request("pricing.settings.save", { ...payload, cityId: "default" })).status, 400);
    assert.equal((await request("pricing.settings.save", { ...payload, pricing: {} })).status, 400);
    payload.pricing.cleaning.wet.rate = 160;
    payload.pricing.cleaning.general.rate = 130;
    const created = await request("pricing.settings.save", payload);
    assert.equal(created.status, 200); assert.equal(created.data.inherited, false);
    assert.equal((await request("pricing.coefficients")).data.lipetsk, 1.3);
    assert.equal((await request("pricing.get", { cityId: "lipetsk" })).data.cleaning.wet.rate, 160);
    assert.equal((await request("pricing.get", { cityId: "sochi" })).data.cleaning.wet.rate, 100);
    assert.equal((await request("pricing.get", { cityId: "unknown" })).data.cleaning.wet.rate, 100);
    assert.equal((await request("pricing.settings.get", { cityId: "unknown" })).status, 400);
    assert.equal((await request("pricing.settings.save", payload)).status, 400);
    const updated = await request("pricing.settings.save", { ...payload, expectedUpdatedAt: created.data.updatedAt });
    assert.equal(updated.status, 200);
    assert.equal((await request("pricing.settings.save", { ...payload, expectedUpdatedAt: "2026-01-01T00:00:00Z" })).status, 400);
    assert.equal((await request("pricing.settings.save", { ...payload, expectedUpdatedAt: undefined })).status, 400);
    const copied = await request("pricing.settings.save", { ...payload, cityId: "voronezh", pricing: updated.data.pricing });
    assert.equal(copied.status, 200);
    assert.deepEqual((await request("pricing.get", { cityId: "voronezh" })).data, updated.data.pricing);
    assert.deepEqual(rows.get("default").data, pricing);
    const followUp = { cityId: "novy-urengoy", summary: "На подтверждение: Думает", description: "Синтетическое обращение", location: "Новый Уренгой", startDateTime: "2099-12-31T23:50:00", endDateTime: "2100-01-01T06:00:00", timeZone: "Europe/Moscow", reminderPolicy: "followUp", advertisingChannel: "Яндекс Директ", intakeChannel: "Telegram" };
    for (const reminderPolicy of ["order", "none", "followUp"]) {
      for (const channels of [{ advertisingChannel: undefined }, { intakeChannel: undefined }, { advertisingChannel: "" }, { intakeChannel: "Другое" }]) {
        assert.equal((await request("calendar.create", { ...followUp, reminderPolicy, ...channels })).status, 400);
      }
    }
    assert.equal(calendarEvents.length, 0, "Без каналов ни один тип события не отправляется в Google");
    assert.equal((await request("calendar.create", followUp)).status, 200);
    assert.equal(calendarEvents.length, 1);
    assert.deepEqual(calendarEvents[0].start, { dateTime: "2099-12-31T23:50:00", timeZone: "Asia/Yekaterinburg" });
    assert.deepEqual(calendarEvents[0].end, { dateTime: "2100-01-01T00:05:00", timeZone: "Asia/Yekaterinburg" });
    assert.equal(calendarEvents[0].colorId, "5");
    assert.equal(calendarEvents[0].transparency, "transparent");
    assert.deepEqual(calendarEvents[0].reminders, { useDefault: false, overrides: [] });
    assert.match(calendarEvents[0].description, /^Синтетическое обращение\nРекламный канал: Яндекс Директ\nКанал поступления: Telegram\n\nДата создания: /);
    assert.equal(calendarEvents[0].extendedProperties.private.advertisingChannel, "Яндекс Директ");
    assert.equal(calendarEvents[0].extendedProperties.private.intakeChannel, "Telegram");
    assert.equal(calendarEvents[0].extendedProperties.private.source, "vershina-manager-calc");
    assert.ok(Number.isFinite(Date.parse(calendarEvents[0].extendedProperties.private.createdAt)));
    for (const override of [{ cityId: "unknown" }, { cityId: undefined }, { startDateTime: "2099-02-30T10:00:00" }, { startDateTime: "2020-01-01T10:00:00" }]) {
      assert.equal((await request("calendar.create", { ...followUp, ...override })).status, 400);
    }
    assert.equal(calendarEvents.length, 1, "Невалидные контакты не отправляются в Google");
    assert.equal((await request("calendar.create", { ...followUp, reminderPolicy: "none", cityId: "unknown" })).status, 200);
    assert.deepEqual(calendarEvents[1].reminders, { useDefault: false, overrides: [] });
    assert.equal((await request("calendar.create", { ...followUp, reminderPolicy: "order", advertisingChannel: "Повторный клиент", intakeChannel: "Телефон" })).status, 200);
    assert.ok(calendarEvents[2].description.includes("Рекламный канал: Повторный клиент\nКанал поступления: Телефон"));
    assert.deepEqual(calendarEvents[2].reminders, { useDefault: false, overrides: [] });
    assert.equal((await request("calendar.create", { ...followUp, cityId: "saratov-engels", advertisingChannel: "Яндекс Услуги" })).status, 200);
    assert.equal(calendarEvents[3].start.timeZone, "Europe/Saratov");
    assert.equal(calendarEvents[3].extendedProperties.private.advertisingChannel, "Яндекс Услуги");
    assert.ok(calendarEvents[3].description.includes("Рекламный канал: Яндекс Услуги"));
    assert.equal(calendarEvents[3].extendedProperties.private.cityId, "saratov");
    for (const reminderPolicy of ["order", "none", "followUp"]) {
      const paused = await request("calendar.create", { ...followUp, cityId: "penza", reminderPolicy });
      assert.equal(paused.status, 400);
      assert.match(paused.error, /не принимает заказы/);
    }
    assert.equal(calendarEvents.length, 4);
    assert.deepEqual((await request("pricing.get", { cityId: "new-city" })).data, pricing);
    assert.equal((await request("calendar.create", { ...followUp, cityId: "new-city" })).status, 200);
    assert.equal(calendarEvents[4].start.timeZone, "Asia/Omsk");
  } finally { globalThis.fetch = originalFetch; globalThis.Deno = originalDeno; }
});
