import { useEffect, useRef, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { MINIMUM_VISIT_PRICE, PRICING_GROUPS, cityPriceLabel, readPrice, setPrice, validatePricing, type CityCoefficients, type CityId, type DirectoryCity, type PricingConfig, type PricingSnapshot } from "../../supabase/functions/_shared/pricing";
import { loadPricingSettings, saveCityPricing } from "./managerApi";

// The API still expects the old fields when saving an existing city price list.
const hiddenFields = new Set(["dry.carpet", "special.remoteTrip"]);
const inputsFor = (pricing: PricingConfig) => Object.fromEntries(PRICING_GROUPS.flatMap((group) => group.fields.map((field) => [field.path.join("."), String(readPrice(pricing, field.path))])));
const fieldLabel = (label: string) => label === "Дополнительный санузел" ? "Санузел" : label === "Выезд только на кухню" ? "Кухня" : label;
const errorText = (error: unknown) => error instanceof Error ? error.message : "Не удалось выполнить запрос";
export default function PricingSettings({ pin, initialCityId, cities, onClose, onSaved, coefficients }: {
  pin: string; initialCityId: CityId; cities: DirectoryCity[]; onClose: () => void; onSaved: (cityId: CityId) => void; coefficients: CityCoefficients;
}) {
  const initialPricingCityId = cities.find(city => city.id === initialCityId)?.id ?? cities[0]?.id ?? "";
  const [cityId, setCityId] = useState<CityId>(initialPricingCityId);
  const [sourceCity, setSourceCity] = useState<CityId>(initialPricingCityId);
  const [targetCity, setTargetCity] = useState<CityId>(cities.find(city => city.id !== initialPricingCityId)?.id ?? initialPricingCityId);
  const [snapshot, setSnapshot] = useState<PricingSnapshot | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const dirty = snapshot !== null && JSON.stringify(values) !== JSON.stringify(inputsFor(snapshot.pricing));
  const closeRef = useRef<() => void>(() => {});
  closeRef.current = () => { if (!busy && (!dirty || window.confirm("Закрыть настройки без сохранения изменений?"))) onClose(); };

  useEffect(() => {
    const focused = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeRef.current(); }
      if (event.key !== "Tab") return;
      const elements = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]') || []).filter((element) => element.getClientRects().length);
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", keydown); focused?.focus(); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setSnapshot(null); setError(""); setMessage("");
    loadPricingSettings(pin, cityId).then((result) => {
      if (cancelled) return;
      setSnapshot(result); setValues(inputsFor(result.pricing));
    }).catch((failure) => { if (!cancelled) setError(errorText(failure)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [pin, cityId, reload]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!snapshot || busy || loading) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const pricing = structuredClone(snapshot.pricing);
      for (const group of PRICING_GROUPS) for (const field of group.fields) {
        const value = values[field.path.join(".")];
        if (!value?.trim()) throw new Error(`Заполните цену: ${field.label}`);
        setPrice(pricing, field.path, Number(value));
      }
      const result = await saveCityPricing(pin, pin, cityId, validatePricing(pricing), snapshot.updatedAt);
      setSnapshot(result); setValues(inputsFor(result.pricing)); onSaved(cityId);
      setMessage(`Цены сохранены: ${cities.find(city => city.id === cityId)?.label ?? cityId}`);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  };

  const copy = async () => {
    if (busy || loading || sourceCity === targetCity) return;
    const sourceLabel = cities.find(city => city.id === sourceCity)?.label;
    const targetLabel = cities.find(city => city.id === targetCity)?.label;
    if (!sourceLabel || !targetLabel) return;
    if (dirty && !window.confirm("Несохранённые изменения не участвуют в копировании. Продолжить?")) return;
    if (!window.confirm(`Заменить ВСЕ цены города «${targetLabel}» сохранёнными ценами города «${sourceLabel}»?`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const [source, target] = await Promise.all([loadPricingSettings(pin, sourceCity), loadPricingSettings(pin, targetCity)]);
      const result = await saveCityPricing(pin, pin, targetCity, source.pricing, target.updatedAt);
      if (cityId === targetCity) { setSnapshot(result); setValues(inputsFor(result.pricing)); }
      onSaved(targetCity); setMessage(`Цены скопированы: ${sourceLabel} → ${targetLabel}`);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  };

  return <div className="manager-pricing-overlay">
    <div ref={dialog} className="manager-pricing-dialog" role="dialog" aria-modal="true" aria-labelledby="pricing-title">
      <div className="manager-pricing-head"><h2 id="pricing-title">Настройка цен</h2><button type="button" disabled={busy} aria-label="Закрыть настройки цен" onClick={() => closeRef.current()}><X size={22} /></button></div>
      <p className="manager-section-note">Постоянный прайс калькулятора хранится в Supabase отдельно для каждого города. Цены публичных сайтов не меняются.</p>
      <p className="manager-section-note">Коэффициент города — отношение ставки генеральной уборки к общему прайсу. Другие ставки могут отличаться. Минимальная цена любого выезда — 6 000 ₽.</p>
      <label className="manager-pricing-city"><span>Настраиваем цены города</span><select disabled={busy} value={cityId} onChange={(event) => {
        if (!dirty || window.confirm("Сменить город без сохранения изменений?")) setCityId(event.target.value as CityId);
      }}>{cities.map((city) => <option key={city.id} value={city.id}>{cityPriceLabel(city, coefficients)}</option>)}</select></label>
      {loading && <p role="status"><LoaderCircle className="spin" size={18} /> Загрузка цен…</p>}
      {snapshot && !loading && <form noValidate onSubmit={save}>
        <p className="manager-section-note">{snapshot.inherited ? "Пока используется общий прайс. Сохранение создаст отдельные цены этого города." : "Используется сохранённый прайс этого города."}</p>
        <fieldset disabled={busy} className="manager-pricing-fields">
          {PRICING_GROUPS.map((group, index) => <details key={group.title} open={index === 0}><summary>{group.title}</summary><div className="manager-pricing-grid">{group.fields.filter((field) => !hiddenFields.has(field.path.join("."))).map((field) => {
            const key = field.path.join(".");
            return <label key={key}><span>{fieldLabel(field.label)}</span><input aria-label={fieldLabel(field.label)} type="number" required min={field.path[field.path.length - 1] === "minimum" ? MINIMUM_VISIT_PRICE : 0} max={10000000} step="0.01" value={values[key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} /></label>;
          })}</div></details>)}
        </fieldset>
        <button type="submit" className="manager-primary" disabled={busy || !dirty && !snapshot.inherited}>{busy ? "Сохраняем…" : "Сохранить цены города"}</button>
      </form>}
      <div className="manager-pricing-copy"><h3>Скопировать цены между городами</h3><p className="manager-section-note">Копируется весь сохранённый прайс. Несохранённые правки не копируются.</p><div className="manager-pricing-grid">
        <label><span>Из города</span><select disabled={busy} value={sourceCity} onChange={(event) => setSourceCity(event.target.value as CityId)}>{cities.map((city) => <option key={city.id} value={city.id}>{cityPriceLabel(city, coefficients)}</option>)}</select></label>
        <label><span>В город</span><select disabled={busy} value={targetCity} onChange={(event) => setTargetCity(event.target.value as CityId)}>{cities.map((city) => <option key={city.id} value={city.id}>{cityPriceLabel(city, coefficients)}</option>)}</select></label>
      </div><button type="button" className="manager-secondary" disabled={busy || loading || sourceCity === targetCity} onClick={copy}>Скопировать</button></div>
      {error && <div role="alert" className="manager-form-error">{error}<button type="button" className="manager-secondary" disabled={busy} onClick={() => { if (!dirty || window.confirm("Загрузить свежие цены без сохранения изменений?")) setReload((value) => value + 1); }}>Загрузить свежие цены</button></div>}
      {message && <p role="status" className="manager-status ok">{message}</p>}
    </div>
  </div>;
}
