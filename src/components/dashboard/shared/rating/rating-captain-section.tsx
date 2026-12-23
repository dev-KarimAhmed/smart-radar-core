import { Heart, ThumbsUp, ThumbsDown } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import {
  AdComplianceVerdict,
  CaptainRatings,
  CriterionVerdict,
  VehicleCriterionKey,
  VehicleRatings,
} from './rating-types';

interface RatingCaptainSectionProps {
  captain: CaptainRatings;
  vehicle: VehicleRatings;
  onSetAdCompliance: (verdict: AdComplianceVerdict) => void;
  onSetVehicleRating: (key: VehicleCriterionKey, verdict: Exclude<CriterionVerdict, null>) => void;
  saveFavorite: boolean;
  onToggleFavorite: () => void;
  isAlreadyFavorite: boolean;
  captainName?: string;
  vehicleInfo?: string;
  tAuto: (key: string, values?: any) => string;
}

const AD_REALITY_ITEMS: { key: VehicleCriterionKey; labelKey: string }[] = [
  { key: 'interior', labelKey: 'ratingModal_vehicleInterior' },
  { key: 'exterior', labelKey: 'ratingModal_vehicleExterior' },
  { key: 'comfort', labelKey: 'ratingModal_vehicleComfortQuiet' },
];

export function RatingCaptainSection({
  captain,
  vehicle,
  onSetAdCompliance,
  onSetVehicleRating,
  saveFavorite,
  onToggleFavorite,
  isAlreadyFavorite,
  captainName,
  vehicleInfo,
  tAuto,
}: RatingCaptainSectionProps) {
  const isFavActive = saveFavorite || isAlreadyFavorite;

  return (
    <div className="space-y-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-sm">
      <div className="flex items-center justify-between gap-2 border-b border-white/5 pb-2">
        <Label className="text-sm font-black text-white flex items-center gap-2">
          <span>{tAuto('ratingModal_captainSectionTitle')}</span>
        </Label>
        <span className="text-[10px] font-bold text-teal-400 bg-teal-500/10 px-2 py-0.5 rounded-full border border-teal-500/20 truncate max-w-[160px]">
          {captainName || tAuto('ratingModal_defaultCaptainName')}
        </span>
      </div>

      {/* 1. Overall Ad & Service Reality Match (مطابقة الإعلان والخدمة للواقع) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-300">{tAuto('ratingModal_adComplianceLabel')}</span>
          <span className="text-[10px] text-slate-500">{tAuto('ratingModal_adComplianceHint')}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onSetAdCompliance(captain.adCompliance === 'compliant' ? null : 'compliant')}
            className={cn(
              "flex items-center justify-center gap-2 h-10 rounded-xl border text-xs font-bold transition-all active:scale-95",
              captain.adCompliance === 'compliant'
                ? "border-emerald-500 bg-emerald-500/20 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                : "border-white/10 bg-black/20 text-slate-400 hover:border-white/20 hover:text-white"
            )}
            aria-pressed={captain.adCompliance === 'compliant'}
          >
            <ThumbsUp className="w-4 h-4 text-emerald-400" />
            <span>{tAuto('ratingModal_thumbPositive')}</span>
          </button>

          <button
            type="button"
            onClick={() => onSetAdCompliance(captain.adCompliance === 'non_compliant' ? null : 'non_compliant')}
            className={cn(
              "flex items-center justify-center gap-2 h-10 rounded-xl border text-xs font-bold transition-all active:scale-95",
              captain.adCompliance === 'non_compliant'
                ? "border-rose-500 bg-rose-500/20 text-rose-300 shadow-[0_0_12px_rgba(244,63,94,0.25)]"
                : "border-white/10 bg-black/20 text-slate-400 hover:border-white/20 hover:text-white"
            )}
            aria-pressed={captain.adCompliance === 'non_compliant'}
          >
            <ThumbsDown className="w-4 h-4 text-rose-400" />
            <span>{tAuto('ratingModal_thumbNegative')}</span>
          </button>
        </div>
      </div>

      {/* 2. Unified Ad-to-Reality Details (binary thumbs, silently split in backend, isolated from captain rank) */}
      <div className="space-y-2.5 border-t border-white/5 pt-2.5">
        {vehicleInfo ? (
          <div className="text-[10px] font-bold text-slate-400 truncate">
            {vehicleInfo}
          </div>
        ) : null}
        {AD_REALITY_ITEMS.map(({ key, labelKey }) => {
          const verdict = vehicle[key];
          return (
            <div key={key} className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-300 leading-tight">{tAuto(labelKey)}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onSetVehicleRating(key, 'up')}
                  aria-pressed={verdict === 'up'}
                  aria-label={tAuto('ratingModal_thumbPositive')}
                  className={cn(
                    "flex h-8 w-9 items-center justify-center rounded-xl border transition-all active:scale-95",
                    verdict === 'up'
                      ? "border-emerald-500 bg-emerald-500/20 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                      : "border-white/10 bg-black/20 text-slate-400 hover:border-white/20 hover:text-white"
                  )}
                >
                  <ThumbsUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onSetVehicleRating(key, 'down')}
                  aria-pressed={verdict === 'down'}
                  aria-label={tAuto('ratingModal_thumbNegative')}
                  className={cn(
                    "flex h-8 w-9 items-center justify-center rounded-xl border transition-all active:scale-95",
                    verdict === 'down'
                      ? "border-rose-500 bg-rose-500/20 text-rose-300 shadow-[0_0_12px_rgba(244,63,94,0.25)]"
                      : "border-white/10 bg-black/20 text-slate-400 hover:border-white/20 hover:text-white"
                  )}
                >
                  <ThumbsDown className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* 3. Optional Favorite Toggle (isolated from ad-credibility score) */}
      <button
        type="button"
        onClick={onToggleFavorite}
        disabled={isAlreadyFavorite}
        className={cn(
          "flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-start transition-all active:scale-[0.99]",
          isFavActive
            ? "border-emerald-500/60 bg-emerald-500/15 shadow-[0_0_15px_rgba(16,185,129,0.2)]"
            : "border-white/10 bg-black/20 hover:border-emerald-500/30 hover:bg-emerald-500/5",
          isAlreadyFavorite && "cursor-default border-emerald-500/40 bg-emerald-500/10"
        )}
      >
        <div className="flex flex-col min-w-0">
          <span className={cn("text-xs font-black", isFavActive ? "text-emerald-300" : "text-white")}>
            {isAlreadyFavorite
              ? tAuto('ratingModal_favoriteAlreadySaved')
              : saveFavorite
                ? tAuto('ratingModal_favoriteWillSave')
                : tAuto('ratingModal_favoriteSave')}
          </span>
          <span className="text-[10px] text-slate-400 mt-0.5 leading-tight">
            {isAlreadyFavorite
              ? tAuto('ratingModal_favoriteAlreadySavedDesc')
              : captainName
                ? tAuto('ratingModal_favoriteDescription', { name: captainName })
                : tAuto('ratingModal_favoriteFallbackDescription')}
          </span>
        </div>
        <div className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-all",
          isFavActive ? "border-emerald-500 bg-emerald-500 text-[#0A0F1D]" : "border-white/10 bg-black/40 text-slate-400"
        )}>
          <Heart className={cn("w-4 h-4", isFavActive ? "fill-current text-white" : "")} />
        </div>
      </button>
    </div>
  );
}
