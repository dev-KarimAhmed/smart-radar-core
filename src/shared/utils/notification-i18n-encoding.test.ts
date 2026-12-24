import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeNotificationPayload,
  parseNotificationContent,
} from './notification-i18n';

test('encodeNotificationPayload embeds standard i18n payload', () => {
  const encoded = encodeNotificationPayload(
    'اكتملت الرحلة بنجاح 💰',
    'تم تسجيل انتهاء الرحلة وأرباحك بنجاح.',
    'Trip Completed Successfully 💰',
    'Trip ended and your earnings have been recorded successfully.'
  );

  assert.equal(encoded.title, 'اكتملت الرحلة بنجاح 💰');
  assert.ok(encoded.description.includes('<!--i18n:'));

  // Parse in Arabic
  const parsedAr = parseNotificationContent(encoded, true);
  assert.equal(parsedAr.title, 'اكتملت الرحلة بنجاح 💰');
  assert.equal(parsedAr.description, 'تم تسجيل انتهاء الرحلة وأرباحك بنجاح.');
  assert.equal(parsedAr.hasTranslation, true);

  // Parse in English
  const parsedEn = parseNotificationContent(encoded, false);
  assert.equal(parsedEn.title, 'Trip Completed Successfully 💰');
  assert.equal(parsedEn.description, 'Trip ended and your earnings have been recorded successfully.');
  assert.equal(parsedEn.hasTranslation, true);
});

test('resolveDynamicNotification translates Trip Completed (Captain)', () => {
  const item = {
    title: 'اكتملت الرحلة بنجاح 💰',
    description: 'تم تسجيل انتهاء الرحلة وأرباحك بنجاح.',
  };

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'Trip Completed Successfully 💰');
  assert.equal(parsedEn.description, 'Trip ended and your earnings have been recorded successfully.');

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'اكتملت الرحلة بنجاح 💰');
  assert.equal(parsedAr.description, 'تم تسجيل انتهاء الرحلة وأرباحك بنجاح.');
});

test('resolveDynamicNotification translates Trip Completed (Rider)', () => {
  const item = {
    title: 'اكتملت الرحلة بنجاح ✅',
    description: 'شكراً لاختيارك رادار. نأمل أن تكون قد استمتعت برحلتك.',
  };

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'Trip Completed Successfully ✅');
  assert.equal(parsedEn.description, 'Thank you for choosing Radar. We hope you enjoyed your ride.');

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'اكتملت الرحلة بنجاح ✅');
  assert.equal(parsedAr.description, 'شكراً لاختيارك رادار. نأمل أن تكون قد استمتعت برحلتك.');
});

test('resolveDynamicNotification translates Trip Accepted (with captain/rider name)', () => {
  const item = {
    title: 'تم قبول عرضك 🎉',
    description: 'وافق karim ahmed على عرضك. ابدأ بالتحرك نحو نقطة الانطلاق الآن.',
  };

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'Your Offer Was Accepted 🎉');
  assert.equal(parsedEn.description, 'karim ahmed accepted your offer. Please start heading to the pickup location now.');

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'تم قبول عرضك 🎉');
  assert.equal(parsedAr.description, 'وافق karim ahmed على عرضك. ابدأ بالتحرك نحو نقطة الانطلاق الآن.');
});

test('resolveDynamicNotification translates Captain Arrived', () => {
  const item = {
    title: 'وصل الكابتن إلى موقعك 📍',
    description: 'الكابتن dulamah faiz fa aljabali بانتظارك الآن في نقطة الانطلاق.',
  };

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'Captain Arrived At Your Location 📍');
  assert.equal(parsedEn.description, 'Captain dulamah faiz fa aljabali is waiting for you at the pickup location.');

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'وصل الكابتن إلى موقعك 📍');
  assert.equal(parsedAr.description, 'الكابتن dulamah faiz fa aljabali بانتظارك الآن في نقطة الانطلاق.');
});

test('resolveDynamicNotification translates Trip Started', () => {
  const item = {
    title: 'بدأت الرحلة 🚗',
    description: 'نتمنى لك رحلة آمنة ومريحة مع رادار.',
  };

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'Trip Started 🚗');
  assert.equal(parsedEn.description, 'Wishing you a safe and comfortable trip with Radar.');

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'بدأت الرحلة 🚗');
  assert.equal(parsedAr.description, 'نتمنى لك رحلة آمنة ومريحة مع رادار.');
});

test('resolveDynamicNotification translates New Captain Offer', () => {
  const item = {
    title: 'عرض كابتن جديد 🚗',
    description: 'وصلك عرض بقيمة 2.14 ج.م من الكابتن dulamah faiz fa aljabali (وصول خلال 1 د)',
  };

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'New Captain Offer 🚗');
  assert.equal(parsedEn.description, 'You received an offer of 2.14 EGP from Captain dulamah faiz fa aljabali (arrival in 1 min)');

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'عرض كابتن جديد 🚗');
  assert.equal(parsedAr.description, 'وصلك عرض بقيمة 2.14 ج.م من الكابتن dulamah faiz fa aljabali (وصول خلال 1 د)');
});

test('New Captain Offer keeps the offer currency and never invents one', () => {
  const offer = (price: string) => ({
    title: 'عرض كابتن معلن جديد 🚗',
    description: `وصلك عرض بقيمة ${price} من الكابتن المعلن سامر (وصول خلال 1 د)`,
  });

  assert.match(parseNotificationContent(offer('1.86 د.أ'), true).description, /1\.86 د\.أ من/);
  assert.match(parseNotificationContent(offer('1.86 د.أ'), false).description, /1\.86 JOD from/);
  assert.match(parseNotificationContent(offer('1.86'), true).description, /1\.86 من/);
});

test('resolveDynamicNotification translates English Management Notice to Arabic', () => {
  const item = {
    title: 'Message from management',
    description: "Please renew your driver's license or vehicle documents to avoid account suspension.",
  };

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'رسالة من الإدارة');
  assert.equal(parsedAr.description, 'يرجى تجديد رخصة القيادة أو وثائق المركبة لتجنب إيقاف الحساب.');

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'Message from management');
  assert.equal(parsedEn.description, "Please renew your driver's license or vehicle documents to avoid account suspension.");
});

test('resolveDynamicNotification translates Referral notifications without leaking rider info', () => {
  const item = {
    title: 'انضمام راكب جديد عبر رابط الإحالة 🎉',
    description: 'انضم الراكب (أحمد علي) عبر رابط الإحالة الخاص بك وتمت إضافته إلى قائمة الركاب المفضلين لديك.',
  };

  const parsedAr = parseNotificationContent(item, true);
  assert.equal(parsedAr.title, 'انضمام شخص جديد عبر رابط الإحالة 🎉');
  assert.equal(parsedAr.description, 'لقد انضم شخص جديد إلى المنصة عبر رابط الإحالة الخاص بك بنجاح.');
  assert.ok(!parsedAr.description.includes('أحمد علي'));

  const parsedEn = parseNotificationContent(item, false);
  assert.equal(parsedEn.title, 'New User Joined via Referral Link 🎉');
  assert.equal(parsedEn.description, 'A new person has joined the platform through your referral link.');
  assert.ok(!parsedEn.description.includes('أحمد علي'));
});

test('resolveDynamicNotification translates Bynkcom welcome and legal log notifications', () => {
  const welcome = {
    title: 'مرحباً بك في شبكة بينكم للإعلان الرقمي 🌟',
    description: 'تم تفعيل حسابك بنجاح وأصبح جاهزاً للاستخدام بالكامل. أهلاً بك في منصة بينكم للإعلان الرقمي.',
  };
  const welcomeEn = parseNotificationContent(welcome, false);
  assert.equal(welcomeEn.title, 'Welcome to Bynkcom Digital Ad Network 🌟');
  assert.equal(
    welcomeEn.description,
    'Your account has been successfully activated and is now ready for full use. Welcome to Bynkcom Digital Ad Network.'
  );
  assert.equal(welcomeEn.titleNeedsTranslation, false);
  assert.equal(welcomeEn.descriptionNeedsTranslation, false);

  const welcomeAr = parseNotificationContent(welcome, true);
  assert.equal(welcomeAr.title, welcome.title);

  const legal = {
    title: 'توثيق السجل القانوني الإلكتروني 🛡️',
    description: 'تم توثيق الإقرار وحفظه في السجل القانوني الإلكتروني في شاشة سجلاتي.',
  };
  const legalEn = parseNotificationContent(legal, false);
  assert.equal(legalEn.title, 'Electronic Legal Log Verification 🛡️');
  assert.equal(
    legalEn.description,
    'The declaration has been verified and saved in the Electronic Legal Log on the My Records screen.'
  );
  assert.equal(legalEn.titleNeedsTranslation, false);
  assert.equal(legalEn.descriptionNeedsTranslation, false);
});
