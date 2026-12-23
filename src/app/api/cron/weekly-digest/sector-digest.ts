// الحصاد الأسبوعي: أرقام مجمعة من لقطات الرتب (بتعيش بعد تطهير 72 ساعة). من غير أي أسماء أو أرقام.
export interface SnapshotRow {
  captain_id: string;
  day: string;
  reviews_positive: number;
  reviews_negative: number;
  favorites: number | null;
}

export interface SectorDigest {
  captainId: string;
  favoritesDelta: number;
  positive: number;
  negative: number;
}

/** One digest per captain who had something change in the window. */
export function summariseWeek(rows: SnapshotRow[]): SectorDigest[] {
  const byCaptain = new Map<string, SnapshotRow[]>();
  for (const row of rows) {
    const list = byCaptain.get(row.captain_id) ?? [];
    list.push(row);
    byCaptain.set(row.captain_id, list);
  }

  const result: SectorDigest[] = [];
  for (const [captainId, list] of byCaptain) {
    list.sort((a, b) => a.day.localeCompare(b.day));
    const counts = list.filter((r) => r.favorites != null).map((r) => Number(r.favorites));
    const digest: SectorDigest = {
      captainId,
      favoritesDelta: counts.length > 1 ? counts[counts.length - 1] - counts[0] : 0,
      positive: list.reduce((sum, r) => sum + r.reviews_positive, 0),
      negative: list.reduce((sum, r) => sum + r.reviews_negative, 0),
    };
    if (digest.favoritesDelta || digest.positive || digest.negative) result.push(digest);
  }
  return result;
}

export function sectorDigestText(digest: SectorDigest) {
  const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
  return {
    titleAr: 'التقرير الإحصائي الأسبوعي',
    bodyAr: `إحصائيات الأسبوع: المفضلة ${signed(digest.favoritesDelta)} | تقييم إيجابي ${digest.positive} | تقييم سلبي ${digest.negative}`,
    titleEn: 'Weekly statistical digest',
    bodyEn: `This week: favorites ${signed(digest.favoritesDelta)} | positive ratings ${digest.positive} | negative ratings ${digest.negative}`,
  };
}

/** Monday of the ISO week, used to keep one digest per captain per week. */
export function weekKey(now: Date): string {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}
