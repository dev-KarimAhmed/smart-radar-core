export const AD_MAX_IMAGE_MB = 5;
export const AD_MAX_VIDEO_MB = 15;
export const AD_MAX_IMAGE_BYTES = AD_MAX_IMAGE_MB * 1024 * 1024;
export const AD_MAX_VIDEO_BYTES = AD_MAX_VIDEO_MB * 1024 * 1024;

export const AD_RECOMMENDED_WIDTH = 904;
export const AD_RECOMMENDED_HEIGHT = 1280;

export const ALLOWED_AD_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
export const ALLOWED_AD_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);

export interface AdTargetingMeta {
  country?: string; // 'JO' | 'EG' | ''
  region?: string; // governorate or district name
  targetDate?: string; // 'YYYY-MM-DD'
  timeFrom?: string; // 'HH:mm'
  timeTo?: string; // 'HH:mm'
  titleEn?: string;
  descriptionAr?: string;
  descriptionEn?: string;
}

const TARGET_PREFIX = '__TARGET__:';

function cleanStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

export function encodeAdTargeting(meta: AdTargetingMeta): string | null {
  const cleaned: AdTargetingMeta = {};
  if (cleanStr(meta.country)) cleaned.country = cleanStr(meta.country).toUpperCase();
  if (cleanStr(meta.region)) cleaned.region = cleanStr(meta.region);
  if (cleanStr(meta.targetDate)) cleaned.targetDate = cleanStr(meta.targetDate);
  if (cleanStr(meta.timeFrom)) cleaned.timeFrom = cleanStr(meta.timeFrom);
  if (cleanStr(meta.timeTo)) cleaned.timeTo = cleanStr(meta.timeTo);
  if (cleanStr(meta.titleEn)) cleaned.titleEn = cleanStr(meta.titleEn);
  if (cleanStr(meta.descriptionAr)) cleaned.descriptionAr = cleanStr(meta.descriptionAr);
  if (cleanStr(meta.descriptionEn)) cleaned.descriptionEn = cleanStr(meta.descriptionEn);

  if (Object.keys(cleaned).length === 0) return null;
  return `${TARGET_PREFIX}${JSON.stringify(cleaned)}`;
}

export function decodeAdTargeting(raw?: string | null): AdTargetingMeta {
  const str = cleanStr(raw);
  if (!str) return {};
  if (str.startsWith(TARGET_PREFIX)) {
    try {
      const parsed = JSON.parse(str.slice(TARGET_PREFIX.length));
      if (parsed && typeof parsed === 'object') {
        return {
          country: cleanStr(parsed.country) || undefined,
          region: cleanStr(parsed.region) || undefined,
          targetDate: cleanStr(parsed.targetDate) || undefined,
          timeFrom: cleanStr(parsed.timeFrom) || undefined,
          timeTo: cleanStr(parsed.timeTo) || undefined,
          titleEn: cleanStr(parsed.titleEn) || undefined,
          descriptionAr: cleanStr(parsed.descriptionAr) || undefined,
          descriptionEn: cleanStr(parsed.descriptionEn) || undefined,
        };
      }
    } catch {
      return {};
    }
  }
  return { region: str };
}

function normalizeArabicText(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function resolveTargetTimeZone(country?: string): string {
  return String(country || '').toUpperCase() === 'EG' ? 'Africa/Cairo' : 'Asia/Amman';
}

function getZonedDateParts(date: Date, timeZone: string): { dateStr: string; timeStr: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  return {
    dateStr: `${get('year')}-${get('month')}-${get('day')}`,
    timeStr: `${get('hour')}:${get('minute')}`,
  };
}

function formatLocalDate(date: Date, country?: string): string {
  return getZonedDateParts(date, resolveTargetTimeZone(country)).dateStr;
}

function formatLocalTime(date: Date, country?: string): string {
  return getZonedDateParts(date, resolveTargetTimeZone(country)).timeStr;
}

export interface AdContextInput {
  countryCode?: string; // 'JO' | 'EG'
  governorate?: string;
  district?: string;
  now?: Date;
}

export function validateAdMediaFile(
  file: File,
  isArabic: boolean,
): { ok: true; isVideo: boolean } | { ok: false; error: string } {
  const isImg = ALLOWED_AD_IMAGE_TYPES.has(file.type);
  const isVid = ALLOWED_AD_VIDEO_TYPES.has(file.type);
  if (!isImg && !isVid) {
    return { ok: false, error: isArabic ? 'نوع الملف غير مدعوم. المسموح: JPG, PNG, WEBP, GIF أو MP4, WEBM.' : 'Unsupported file type.' };
  }
  if (isImg && file.size > AD_MAX_IMAGE_BYTES) {
    return { ok: false, error: isArabic ? `حجم الصورة يتجاوز الحد الأقصى المسموح (${AD_MAX_IMAGE_MB} ميجابايت).` : `Image exceeds ${AD_MAX_IMAGE_MB} MB.` };
  }
  if (isVid && file.size > AD_MAX_VIDEO_BYTES) {
    return { ok: false, error: isArabic ? `حجم الفيديو يتجاوز الحد الأقصى المسموح (${AD_MAX_VIDEO_MB} ميجابايت).` : `Video exceeds ${AD_MAX_VIDEO_MB} MB.` };
  }
  return { ok: true, isVideo: isVid };
}

export function isAdScheduleExpired(targeting?: AdTargetingMeta, now: Date = new Date()): boolean {
  if (!targeting?.targetDate) return false;
  const todayStr = formatLocalDate(now, targeting.country);
  if (targeting.targetDate < todayStr) return true;
  if (targeting.targetDate === todayStr && targeting.timeTo) {
    return formatLocalTime(now, targeting.country) > targeting.timeTo;
  }
  return false;
}

export function validateAdSchedule(
  meta: Pick<AdTargetingMeta, 'targetDate' | 'timeFrom' | 'timeTo' | 'country'>,
  isArabic: boolean,
  now: Date = new Date(),
  previous?: Pick<AdTargetingMeta, 'targetDate' | 'timeFrom' | 'timeTo'>,
): { ok: true } | { ok: false; error: string } {
  const todayStr = formatLocalDate(now, meta.country);
  const currentHm = formatLocalTime(now, meta.country);
  const targetDate = cleanStr(meta.targetDate);
  const timeFrom = cleanStr(meta.timeFrom);
  const timeTo = cleanStr(meta.timeTo);

  const dateChanged = !previous || targetDate !== cleanStr(previous.targetDate);
  const fromChanged = !previous || timeFrom !== cleanStr(previous.timeFrom);
  const toChanged = !previous || timeTo !== cleanStr(previous.timeTo);

  if (dateChanged && targetDate && targetDate < todayStr) {
    return {
      ok: false,
      error: isArabic ? 'لا يمكن اختيار تاريخ في الماضي.' : 'Cannot select a past date.',
    };
  }

  const isToday = !targetDate || targetDate === todayStr;
  if (fromChanged && isToday && timeFrom && timeFrom < currentHm) {
    return {
      ok: false,
      error: isArabic
        ? 'لا يمكن اختيار وقت بدء قبل الوقت الحالي.'
        : 'Start time cannot be earlier than the current time.',
    };
  }
  if (toChanged && isToday && timeTo && timeTo <= currentHm) {
    return {
      ok: false,
      error: isArabic
        ? 'لا يمكن اختيار وقت انتهاء قبل الوقت الحالي.'
        : 'End time must be after the current time.',
    };
  }
  if (timeFrom && timeTo && timeTo <= timeFrom) {
    return {
      ok: false,
      error: isArabic
        ? 'وقت الانتهاء يجب أن يكون بعد وقت البدء.'
        : 'End time must be after start time.',
    };
  }
  return { ok: true };
}

export function doesAdMatchContext(ad: any, context: AdContextInput): boolean {
  if (!ad) return false;
  const targeting: AdTargetingMeta = ad.targeting || decodeAdTargeting(ad.target_district);
  const now = context.now || new Date();

  if (targeting.country) {
    const userCountry = (context.countryCode || '').trim().toUpperCase();
    if (!userCountry || userCountry !== targeting.country.toUpperCase()) {
      return false;
    }
  }

  if (targeting.region) {
    const targetNorm = normalizeArabicText(targeting.region);
    const govNorm = normalizeArabicText(context.governorate || '');
    const distNorm = normalizeArabicText(context.district || '');
    const matchesGov = govNorm && (govNorm === targetNorm || govNorm.includes(targetNorm) || targetNorm.includes(govNorm));
    const matchesDist = distNorm && (distNorm === targetNorm || distNorm.includes(targetNorm) || targetNorm.includes(distNorm));
    if (!matchesGov && !matchesDist) {
      return false;
    }
  }

  if (targeting.targetDate) {
    const todayStr = formatLocalDate(now, targeting.country || context.countryCode);
    if (todayStr !== targeting.targetDate) {
      return false;
    }
  }

  if (targeting.timeFrom || targeting.timeTo) {
    const currentHm = formatLocalTime(now, targeting.country || context.countryCode);
    const from = targeting.timeFrom;
    const to = targeting.timeTo;
    if (from && to) {
      if (from <= to) {
        if (currentHm < from || currentHm > to) return false;
      } else {
        // Overnight window e.g. 22:00 to 02:00
        if (currentHm < from && currentHm > to) return false;
      }
    } else if (from && currentHm < from) {
      return false;
    } else if (to && currentHm > to) {
      return false;
    }
  }

  return true;
}
