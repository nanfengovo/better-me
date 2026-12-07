import { privateKey, privateStorage } from "../../lib/identity";
import { isStaticPublicPreview } from "../../lib/runtime-mode";

const WEATHER_CACHE_PREFIX = "betterme.weather.v1:";
const WEATHER_CACHE_TTL_MS = 20 * 60 * 1_000;
export const WEATHER_LIVE_ENABLED_KEY = "weatherLiveEnabled";

export function isWeatherLiveEnabled(): boolean {
  try {
    return privateStorage.getItem(WEATHER_LIVE_ENABLED_KEY) === "true";
  } catch {
    return false;
  }
}

export function setWeatherLiveEnabled(enabled: boolean): void {
  try {
    if (enabled) privateStorage.setItem(WEATHER_LIVE_ENABLED_KEY, "true");
    else privateStorage.removeItem(WEATHER_LIVE_ENABLED_KEY);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export type WeatherIconKind = "sunny" | "partly-cloudy" | "cloudy" | "rainy";
export type WeatherSkyPalette = WeatherIconKind | "night";

export interface WeatherCitySpec {
  id: string;
  cityZh: string;
  cityEn: string;
  lat: number;
  lon: number;
}

export interface LiveWeatherSnapshot {
  temp: number;
  low: number;
  high: number;
  humidity: number;
  weatherCode: number;
  fetchedAt: number;
}

export const WEATHER_CITIES: readonly WeatherCitySpec[] = [
  { id: "shanghai", cityZh: "Shanghai", cityEn: "Shanghai", lat: 31.2304, lon: 121.4737 },
  { id: "beijing", cityZh: "Beijing", cityEn: "Beijing", lat: 39.9042, lon: 116.4074 },
  { id: "shenzhen", cityZh: "Shenzhen", cityEn: "Shenzhen", lat: 22.5431, lon: 114.0579 },
  { id: "hangzhou", cityZh: "Hangzhou", cityEn: "Hangzhou", lat: 30.2741, lon: 120.1551 },
];

export const WEATHER_CITIES_COUNT = WEATHER_CITIES.length;

export function mapWmoWeatherCode(code: number): {
  zh: string;
  en: string;
  kind: WeatherIconKind;
} {
  if (code === 0) return { zh: "晴", en: "Sunny", kind: "sunny" };
  if (code === 1) return { zh: "少云", en: "Mostly Clear", kind: "partly-cloudy" };
  if (code === 2) return { zh: "多云", en: "Partly Cloudy", kind: "partly-cloudy" };
  if (code === 3) return { zh: "阴", en: "Overcast", kind: "cloudy" };
  if (code === 45 || code === 48) return { zh: "雾", en: "Fog", kind: "cloudy" };
  if (code >= 51 && code <= 62) return { zh: "小雨", en: "Light Rain", kind: "rainy" };
  if (code >= 63 && code <= 67) return { zh: "中雨", en: "Moderate Rain", kind: "rainy" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { zh: "雪", en: "Snow", kind: "cloudy" };
  }
  if (code >= 80 && code <= 82) return { zh: "阵雨", en: "Showers", kind: "rainy" };
  if (code >= 95 && code <= 99) return { zh: "雷阵雨", en: "Thunderstorm", kind: "rainy" };
  return { zh: "多云", en: "Cloudy", kind: "partly-cloudy" };
}

export function canFetchLiveWeather(): boolean {
  if (!isWeatherLiveEnabled()) return false;
  if (typeof window === "undefined" || typeof globalThis.fetch !== "function") return false;
  if (isStaticPublicPreview()) return false;
  const { protocol, hostname } = window.location;
  if (protocol !== "http:" && protocol !== "https:") return false;
  if (
    !hostname ||
    hostname.endsWith(".invalid") ||
    hostname.endsWith(".test") ||
    hostname.endsWith(".example")
  ) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  return true;
}

export function readCachedWeather(cityId: string): LiveWeatherSnapshot | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(privateKey(`${WEATHER_CACHE_PREFIX}${cityId}`));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LiveWeatherSnapshot>;
    if (
      typeof parsed.temp !== "number" ||
      !Number.isFinite(parsed.temp) ||
      typeof parsed.low !== "number" ||
      !Number.isFinite(parsed.low) ||
      typeof parsed.high !== "number" ||
      !Number.isFinite(parsed.high) ||
      typeof parsed.humidity !== "number" ||
      !Number.isFinite(parsed.humidity) ||
      typeof parsed.weatherCode !== "number" ||
      !Number.isFinite(parsed.weatherCode) ||
      typeof parsed.fetchedAt !== "number" ||
      !Number.isFinite(parsed.fetchedAt)
    ) {
      return null;
    }
    if (Date.now() - parsed.fetchedAt >= WEATHER_CACHE_TTL_MS) return null;
    return {
      temp: parsed.temp,
      low: parsed.low,
      high: parsed.high,
      humidity: parsed.humidity,
      weatherCode: parsed.weatherCode,
      fetchedAt: parsed.fetchedAt,
    };
  } catch {
    return null;
  }
}

export function writeCachedWeather(cityId: string, snapshot: LiveWeatherSnapshot): void {
  try {
    globalThis.sessionStorage?.setItem(
      privateKey(`${WEATHER_CACHE_PREFIX}${cityId}`),
      JSON.stringify(snapshot),
    );
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export async function fetchOpenMeteoWeather(
  city: WeatherCitySpec,
  signal: AbortSignal,
): Promise<LiveWeatherSnapshot> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}&current=temperature_2m,relative_humidity_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
  const response = await globalThis.fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`open_meteo_${response.status}`);
  const data = (await response.json()) as {
    current?: {
      temperature_2m?: unknown;
      relative_humidity_2m?: unknown;
      weather_code?: unknown;
    };
    daily?: {
      temperature_2m_max?: unknown[];
      temperature_2m_min?: unknown[];
    };
  };
  const temp = Number(data.current?.temperature_2m);
  const humidity = Number(data.current?.relative_humidity_2m);
  const weatherCode = Number(data.current?.weather_code);
  const high = Number(data.daily?.temperature_2m_max?.[0]);
  const low = Number(data.daily?.temperature_2m_min?.[0]);
  if (
    !Number.isFinite(temp) ||
    !Number.isFinite(humidity) ||
    !Number.isFinite(weatherCode) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low)
  ) {
    throw new Error("open_meteo_invalid_payload");
  }
  return {
    temp,
    low,
    high,
    humidity,
    weatherCode,
    fetchedAt: Date.now(),
  };
}

export function WeatherSkyIcon({ kind }: { kind: WeatherSkyPalette }) {
  if (kind === "sunny") {
    return (
      <svg className="os-widget-weather-svg" width="34" height="28" viewBox="0 0 34 28" aria-hidden="true">
        <defs>
          <radialGradient id="bm-sun-aura" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FDE047" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="bm-sun-only" cx="44%" cy="38%" r="58%">
            <stop offset="0%" stopColor="#FEF9C3" />
            <stop offset="52%" stopColor="#FACC15" />
            <stop offset="100%" stopColor="#F59E0B" />
          </radialGradient>
        </defs>
        <circle cx="19" cy="14" r="13.5" fill="url(#bm-sun-aura)" />
        <circle cx="19" cy="14" r="8.8" fill="url(#bm-sun-only)" />
      </svg>
    );
  }
  if (kind === "night") {
    return (
      <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
        <defs>
          <linearGradient id="bm-moon-crescent" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FEF9C3" />
            <stop offset="65%" stopColor="#E0F2FE" />
            <stop offset="100%" stopColor="#93C5FD" />
          </linearGradient>
          <linearGradient id="bm-night-cloud" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#E2E8F0" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#94A3B8" stopOpacity="0.78" />
          </linearGradient>
        </defs>
        <circle cx="10" cy="7.5" r="1" fill="#E0F2FE" opacity="0.88" />
        <circle cx="30" cy="6.5" r="0.85" fill="#FEF08A" opacity="0.78" />
        <path d="M23.6 5.2a7.2 7.2 0 1 0 5.6 11.4A6.1 6.1 0 0 1 23.6 5.2Z" fill="url(#bm-moon-crescent)" />
        <path d="M9.8 23.4h13.8a4.5 4.5 0 0 0 .45-8.96A6 6 0 0 0 12.2 12.9a4.8 4.8 0 0 0-2.4 10.5Z" fill="url(#bm-night-cloud)" />
      </svg>
    );
  }
  if (kind === "cloudy") {
    return (
      <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
        <defs>
          <linearGradient id="bm-cloud-back" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#E2E8F0" />
            <stop offset="100%" stopColor="#94A3B8" />
          </linearGradient>
          <linearGradient id="bm-cloud-front" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#CBD5E1" />
          </linearGradient>
        </defs>
        <path d="M15.8 18.5h12.6a4.4 4.4 0 0 0 .4-8.78A5.8 5.8 0 0 0 17.8 8.3a4.7 4.7 0 0 0-2 10.2Z" fill="url(#bm-cloud-back)" opacity="0.84" />
        <path d="M8.8 23.2h15.6a5.3 5.3 0 0 0 .55-10.56A7.1 7.1 0 0 0 11.2 10.9a5.7 5.7 0 0 0-2.4 12.3Z" fill="url(#bm-cloud-front)" />
      </svg>
    );
  }
  if (kind === "rainy") {
    return (
      <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
        <defs>
          <linearGradient id="bm-rain-cloud" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#F8FAFC" />
            <stop offset="100%" stopColor="#94A3B8" />
          </linearGradient>
        </defs>
        <path d="M9.5 19.2h15.2a4.9 4.9 0 0 0 .5-9.76A6.6 6.6 0 0 0 12 7.8a5.2 5.2 0 0 0-2.5 11.4Z" fill="url(#bm-rain-cloud)" />
        <line x1="13" y1="21.2" x2="11.3" y2="25.8" stroke="#7DD3FC" strokeWidth="1.65" strokeLinecap="round" />
        <line x1="18.5" y1="21.2" x2="16.8" y2="25.8" stroke="#38BDF8" strokeWidth="1.65" strokeLinecap="round" />
        <line x1="24" y1="21.2" x2="22.3" y2="25.8" stroke="#7DD3FC" strokeWidth="1.65" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="os-widget-weather-svg" width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
      <defs>
        <radialGradient id="bm-partly-aura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FDE047" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="bm-sun-disc" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="55%" stopColor="#FACC15" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
        <linearGradient id="bm-cloud-body" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#E2E8F0" />
        </linearGradient>
      </defs>
      <circle cx="24" cy="10.2" r="10.2" fill="url(#bm-partly-aura)" />
      <circle cx="24" cy="10.2" r="6.8" fill="url(#bm-sun-disc)" />
      <path d="M10.2 23.4h15.4a5.4 5.4 0 0 0 .6-10.76A7.2 7.2 0 0 0 12.4 10.8a5.8 5.8 0 0 0-2.2 12.6Z" fill="url(#bm-cloud-body)" />
    </svg>
  );
}
