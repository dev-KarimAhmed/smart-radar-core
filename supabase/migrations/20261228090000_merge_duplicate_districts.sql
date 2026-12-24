-- The same district exists twice under two spellings ("قصبة عمان" / "لواء قصبة عمان"), and Irbid and
-- Madaba exist twice as governorates. Captains of one place then do not count as the same district.
-- Keeps the older row (the one people already use, with an English name), moves every reference to it,
-- and removes the copy. Safe to run again: a pair that is already merged is skipped.
DO $merge$
DECLARE
  v_pair record;
  v_gov bigint;
  v_gov_copy bigint;
  v_keep bigint;
  v_copy bigint;
BEGIN
  FOR v_pair IN
    SELECT * FROM (VALUES ('إربد', 'اربد'), ('مأدبا', 'مادبا')) AS t(keep_name, copy_name)
  LOOP
    SELECT id INTO v_gov FROM public.governorates WHERE name_ar = v_pair.keep_name;
    SELECT id INTO v_gov_copy FROM public.governorates WHERE name_ar = v_pair.copy_name;
    CONTINUE WHEN v_gov IS NULL OR v_gov_copy IS NULL;

    UPDATE public.districts SET governorate_id = v_gov WHERE governorate_id = v_gov_copy;
    UPDATE public.profiles SET governorate_id = v_gov WHERE governorate_id = v_gov_copy;
    UPDATE public.links_campaigns SET governorate_id = v_gov WHERE governorate_id = v_gov_copy;
    -- districts cascade on delete, so stop rather than lose one that did not move
    IF EXISTS (SELECT 1 FROM public.districts WHERE governorate_id = v_gov_copy) THEN
      RAISE EXCEPTION 'districts still point at the duplicate governorate %', v_pair.copy_name;
    END IF;
    DELETE FROM public.governorates WHERE id = v_gov_copy;
  END LOOP;

  FOR v_pair IN
    SELECT * FROM (VALUES
      ('عمان', 'قصبة عمان', 'لواء قصبة عمان'),
      ('عمان', 'ماركا', 'لواء ماركا'),
      ('عمان', 'الجامعة', 'لواء الجامعة'),
      ('عمان', 'وادي السير', 'لواء وادي السير'),
      ('عمان', 'القويسمة', 'لواء القويسمة'),
      ('إربد', 'قصبة إربد', 'لواء قصبة اربد'),
      ('إربد', 'بني عبيد', 'لواء بني عبيد'),
      ('الزرقاء', 'قصبة الزرقاء', 'لواء قصبة الزرقاء'),
      ('الزرقاء', 'الرصيفة', 'لواء الرصيفة'),
      ('العقبة', 'قصبة العقبة', 'لواء قصبة العقبة')
    ) AS t(gov, keep_name, copy_name)
  LOOP
    SELECT d.id INTO v_keep FROM public.districts d JOIN public.governorates g ON g.id = d.governorate_id
     WHERE g.name_ar = v_pair.gov AND d.name_ar = v_pair.keep_name;
    SELECT d.id INTO v_copy FROM public.districts d JOIN public.governorates g ON g.id = d.governorate_id
     WHERE g.name_ar = v_pair.gov AND d.name_ar = v_pair.copy_name;
    CONTINUE WHEN v_keep IS NULL OR v_copy IS NULL;

    UPDATE public.profiles SET district_id = v_keep WHERE district_id = v_copy;
    UPDATE public.links_campaigns SET district_id = v_keep WHERE district_id = v_copy;
    DELETE FROM public.districts WHERE id = v_copy;
  END LOOP;
END
$merge$;
