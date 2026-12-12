import { readAdAudience } from './ad-audience';
import { decodeAdTargeting } from './ad-targeting';
import {
  firstMediaObject,
  firstString,
  isImageMedia,
  isVideoMedia,
} from './ad-media-helpers';

export function mapAdCampaignRow(row: Record<string, any>) {
  const title = firstString(row.title, row.title_ar, row.name_ar, row.name, row.content?.title);
  const description = firstString(row.description, row.description_ar, row.content?.description);
  const primaryMedia = firstMediaObject(
    row.media,
    row.asset,
    row.creative,
    row.content?.media,
    row.content?.asset,
    row.content?.creative,
    row.assets,
    row.content?.assets,
  );
  const mediaType = firstString(
    row.mediaType,
    row.media_type,
    row.contentType,
    row.content_type,
    row.mimeType,
    row.mime_type,
    row.adFormat,
    row.ad_format,
    row.format,
    row.type,
    row.kind,
    primaryMedia?.mediaType,
    primaryMedia?.media_type,
    primaryMedia?.contentType,
    primaryMedia?.content_type,
    primaryMedia?.mimeType,
    primaryMedia?.mime_type,
    primaryMedia?.format,
    primaryMedia?.type,
    primaryMedia?.kind,
    row.content?.mediaType,
    row.content?.media_type,
    row.content?.contentType,
    row.content?.content_type,
    row.content?.mimeType,
    row.content?.mime_type,
    row.content?.adFormat,
    row.content?.ad_format,
    row.content?.format,
    row.content?.type,
  );
  const mediaUrl = firstString(
    row.mediaUrl,
    row.media_url,
    row.fileUrl,
    row.file_url,
    row.assetUrl,
    row.asset_url,
    row.creativeUrl,
    row.creative_url,
    primaryMedia?.url,
    primaryMedia?.src,
    primaryMedia?.href,
    primaryMedia?.mediaUrl,
    primaryMedia?.media_url,
    primaryMedia?.fileUrl,
    primaryMedia?.file_url,
    primaryMedia?.assetUrl,
    primaryMedia?.asset_url,
    primaryMedia?.creativeUrl,
    primaryMedia?.creative_url,
    row.content?.mediaUrl,
    row.content?.media_url,
    row.content?.fileUrl,
    row.content?.file_url,
    row.content?.assetUrl,
    row.content?.asset_url,
    row.content?.creativeUrl,
    row.content?.creative_url,
  );
  const videoUrl =
    firstString(
      row.videoUrl,
      row.video_url,
      row.video,
      row.videoSrc,
      row.video_src,
      primaryMedia?.videoUrl,
      primaryMedia?.video_url,
      primaryMedia?.video,
      primaryMedia?.videoSrc,
      primaryMedia?.video_src,
      row.content?.videoUrl,
      row.content?.video_url,
      row.content?.video,
      row.content?.videoSrc,
      row.content?.video_src,
    ) || (isVideoMedia(mediaUrl, mediaType) ? mediaUrl : undefined);
  const posterUrl = firstString(
    row.posterUrl,
    row.poster_url,
    row.bannerUrl,
    row.banner_url,
    row.image_url,
    row.imageUrl,
    row.image,
    row.adImage,
    row.ad_image,
    row.thumbnailUrl,
    row.thumbnail_url,
    row.coverUrl,
    row.cover_url,
    primaryMedia?.posterUrl,
    primaryMedia?.poster_url,
    primaryMedia?.bannerUrl,
    primaryMedia?.banner_url,
    primaryMedia?.imageUrl,
    primaryMedia?.image_url,
    primaryMedia?.image,
    primaryMedia?.thumbnailUrl,
    primaryMedia?.thumbnail_url,
    primaryMedia?.coverUrl,
    primaryMedia?.cover_url,
    row.content?.posterUrl,
    row.content?.poster_url,
    row.content?.bannerUrl,
    row.content?.banner_url,
    row.content?.imageUrl,
    row.content?.image_url,
    row.content?.image,
    row.content?.adImage,
    row.content?.ad_image,
    row.content?.thumbnailUrl,
    row.content?.thumbnail_url,
    row.content?.coverUrl,
    row.content?.cover_url,
    isImageMedia(mediaUrl, mediaType) ? mediaUrl : undefined,
  );
  const whatsapp = firstString(
    row.whatsapp,
    row.whatsapp_link,
    row.whatsapp_number,
    row.contact_whatsapp,
  );
  const phone = firstString(
    row.phone,
    row.phone_link,
    row.phone_number,
    row.contact_phone,
  );
  const geoLoc = firstString(
    row.geoLoc,
    row.geo_url,
    row.map_url,
    row.location_url,
  );
  const targetScale = firstString(row.targetScale, row.target_scale);
  const targetLocationName = firstString(
    row.targetLocationName,
    row.target_location_name,
    row.target_district,
    row.target_governorate,
  );

  const targeting = decodeAdTargeting(row.target_district);
  const resolvedVideoUrl = videoUrl || (row.is_video ? mediaUrl : undefined);
  const resolvedMediaType = mediaType || (row.is_video ? 'video' : 'image');
  const resolvedTitleEn = targeting.titleEn || firstString(row.title_en, row.titleEn);
  const resolvedDescAr = targeting.descriptionAr || description;
  const resolvedDescEn = targeting.descriptionEn || firstString(row.description_en, row.descriptionEn);

  return {
    ...row,
    id: String(row.id),
    title,
    titleEn: resolvedTitleEn,
    description: resolvedDescAr,
    descriptionEn: resolvedDescEn,
    mediaType: resolvedMediaType,
    mediaUrl,
    videoUrl: resolvedVideoUrl,
    posterUrl,
    bannerUrl: posterUrl,
    whatsapp,
    phone,
    geoLoc,
    targetScale,
    targetLocationName,
    targeting,
    isPlatformAd: true,
    adType: row.adType || row.ad_type,
    forDriver: readAdAudience(row) === 'captain',
    buttonText: firstString(row.buttonText, row.button_text, row.cta_text),
    content: {
      ...(row.content || {}),
      title,
      titleEn: resolvedTitleEn,
      description: resolvedDescAr,
      descriptionEn: resolvedDescEn,
      mediaType: resolvedMediaType,
      mediaUrl,
      videoUrl: resolvedVideoUrl,
      posterUrl,
      media: {
        type: resolvedVideoUrl ? 'video' : 'image',
        url: resolvedVideoUrl || posterUrl || mediaUrl,
      },
    },
  };
}

