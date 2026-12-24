# بيان الملفات وبصمات SHA-256

الاعتماديات بين الملفات هي الـ import في كل ملف، وترتيب الهجرات بأسمائها.

| الملف | المهمة | يعتمد على | SHA-256 |
| --- | --- | --- | --- |
| package.json | إعداد |  | c3eca2a09e9f4b3edfbf26293a20e58df060ca4b5acf8a5734ae4b78c96a2fef |
| src/app/api/admin/links/links-admin-actions.test.ts | اختبار وحدة | ./links-admin-actions | 2d89d5e27d6e022245a9a06554232f131e998abd7f5ccc9055ea70589378d031 |
| src/app/api/admin/links/links-admin-actions.ts | واجهة سيرفر |  | 6657fd931e458cf73bdba5416b9d9ed6785be95182332461db0b7f063142ad78 |
| src/app/api/admin/links/route.ts | واجهة سيرفر | ./links-admin-actions, ./screen-campaign | c9b5ac8322f4120a98e9cf37aa2ce07ee1270719e6e71aeda544caf380e4f008 |
| src/app/api/admin/links/screen-campaign.test.ts | اختبار وحدة | ./screen-campaign | 7bf72774518a57314ff8f5dafc45b70bbe1849612774703e5c4bcd1f48aa5798 |
| src/app/api/admin/links/screen-campaign.ts | واجهة سيرفر |  | 2e1c1da1027cc2cd63f7605bdfeef58f4cb90fea2f1b471f01e8507e6c1e5acb |
| src/app/api/admin/users/services/users-referrals-actions.ts | واجهة سيرفر | ./users-shared | 255de0e87a4bc2bbff9460a55a5899b0bca4488a378db6f218f19a40d25830f0 |
| src/app/api/advertiser/campaigns/campaign-input.test.ts | اختبار وحدة | ./campaign-input | 8d4cf31229c6419b5329789e847ff2654e88dc5c1a767fdc903c4725e2448800 |
| src/app/api/advertiser/campaigns/campaign-input.ts | واجهة سيرفر |  | 42eb1e6a8e10f2214add0ab372c1adfb57b10684f796fbe48d682cc04333f101 |
| src/app/api/advertiser/campaigns/route.ts | واجهة سيرفر | ./campaign-input | b4a64e6556e504e90468a6f42283511d03aef2068a5c21a8064589246cc0d800 |
| src/app/api/auth/login/login-profile-query.test.ts | اختبار وحدة | ./login-profile-query | ae9ae18b2fb20261dbf4f5df6b336c5ab4a8593aa2dfd6d28b71fcf6f70e3fab |
| src/app/api/auth/login/login-profile-query.ts | واجهة سيرفر |  | 6d620d4bbb83b182500e79dde816ab0b12e6c21d01175afc0fc600cc3ef25969 |
| src/app/api/auth/login/route.ts | واجهة سيرفر | ./login-email-fallback, ./login-profile-checks, ./login-profile-query, ./login-session-guard | ae705d3e0deeae9eb3484cc9807939b0304fefe4f66f536b3064d7bdddb7024e |
| src/app/api/auth/register/register-validation.ts | واجهة سيرفر |  | 18476a8e14a24b71e1f0b5fa6425a00eabadd8c24fba0abaa03a88ffe7fb821a |
| src/app/api/auth/register/route.ts | واجهة سيرفر | ./register-uniqueness, ./register-validation, ./rider-onboarding | abbc791f431a2f9cee25162881ae6b0fccfd5d2f0603e1e9576698367f82a67a |
| src/app/providers.tsx | إعداد | @/features/links/components/contract | 0951486478fcdfe5d42d965795df9ac4419a517ad4522c03995b851984261f05 |
| src/features/account/components/history-tab/ranks/history-ranks-types.ts | واجهة |  | a8aedf869e85c83ae4f6ea089e23484d8f93602d7e1cb55d532a9025fa3cb77d |
| src/features/account/services/favorite-captains-cache.ts | خدمة |  | 0818216d4b1f9678cc12d6ac08213dcc6179fb2f6713f172bf974774837cdb61 |
| src/features/account/services/favorite-captains.ts | خدمة | ./favorite-captains-cache | b3640efa322a43b481903a5a30cf0d7a6e9c075909f843280aca5b6d87db5cfc |
| src/features/admin/components/admin-view.tsx | واجهة | ../context/admin-permissions-context, ../hooks/use-admin-view-permissions, ./admin/admin-top-bar, ./admin/admins-management-panel, ./admin/drivers-management-tab, ./admin/hourly-rates-management-panel | 4a430eaab771fd810468026dcc00afc64621d765848cd347c6dd3474e1645260 |
| src/features/admin/components/admin/panels/links-sector/links-admin-ranks.tsx | واجهة | ./links-admin-styles, ./links-admin-types | 0a614aa07e159c072c059d0caed4d4ab2e9aace8339f7a449b69e8ece476041d |
| src/features/admin/components/admin/panels/links-sector/links-admin-reviews.tsx | واجهة | ./links-admin-styles, ./links-admin-types | 62f7f9a70213c22b3084113d717603aca4746a9dea42bc420bccf0141314b195 |
| src/features/admin/components/admin/panels/links-sector/links-admin-settings.tsx | واجهة | ./links-admin-styles, ./links-admin-types | f802a188a6d97ecc587abc52a601d2370774469d36deb3abae595df675a21ecb |
| src/features/admin/components/admin/panels/links-sector/links-admin-styles.ts | واجهة |  | 5cf44327c232465ac1c7f2231d579bae87b7aad8734746a19a5d287427facef2 |
| src/features/admin/components/admin/panels/links-sector/links-admin-types.ts | واجهة |  | 197ddbb2dee8ce0ac06b888a9a3bf2c002d1e369a31b27efd11a6b7286ecfe67 |
| src/features/admin/components/admin/panels/links-sector/links-sector-admin-panel.tsx | واجهة | ./links-admin-ranks, ./links-admin-reviews, ./links-admin-settings, ./links-admin-styles, ./use-links-admin | a709e8d9ca566b6d33800d4c34d00c7ef16eab291c2e0503a27b268b9571112c |
| src/features/admin/components/admin/panels/links-sector/use-links-admin.ts | واجهة | ./links-admin-types | 377f1014e168fb1d9abac90d25fc29162d0e7e29e66afefba8cea7610571cd3e |
| src/features/admin/components/admin/parts/admin-view-tabs-list.tsx | واجهة |  | b113114c6f3c21a9142e685b898d24515335677f32e604b0f822f8c1d794cb3d |
| src/features/admin/hooks/use-admin-view-permissions.ts | منطق الشاشة | ../components/admin/admins-management-panel, ../lib/admin-api-client | 9ed33c908ba0c1631791ccd2fff5588f6da84d3c1a763700946b1e53a65e0990 |
| src/features/ads/services/ad-stage-metrics.ts | خدمة |  | 3e7f4ce1c8d116146744afe692e6a529100354912383c31d27b906a448881a04 |
| src/features/advertiser/components/advertiser-real-portal.tsx | واجهة |  | 90f67c5bb3f1b594b5cba1c4ad0873721a0ac3331c954fc52dea95b9ea45f952 |
| src/features/advertiser/components/advertiser-workspace.tsx | واجهة | ./advertiser-portal, ./advertiser-real-portal, @/features/links/contract | 03381096b81c522eba7f3b44022a37bd5c7f638a6de8bc1cc6a797aa47d9b6fc |
| src/features/auth/services/supabase-auth.ts | خدمة | ./supabase-auth-logic, ./supabase-auth-session, ./supabase-auth-storage, ./supabase-captain-sync, @/features/links/contract | b35e8b3724c70e2a54c3f3382969c9e640189f142f9f66802822e78171d5cde3 |
| src/features/captain/components/view/captain-header.tsx | واجهة | ../../state/captain-state-machine, ../market-status-indicator, ./captain-referral-copy-button, @/features/links/components/contract | de6b6ae97f2cd4a2680f8b1aba9a7e090da421b350c6567851024109eff168b9 |
| src/features/captain/services/offer-band.test.ts | اختبار وحدة | ./offer-band | 3fa3368af358668c4be97d97ca07465fcdc93f4e0c953752e589e89fc7c16ebb |
| src/features/captain/services/offer-band.ts | خدمة |  | 2af64204f26584a91a0a2f07e2c149ca886b8a719ea28032a67256df814e1a2d |
| src/features/links/components/contract.ts | واجهة | ./links-invite-listener, ./links-network-button, ./links-sector-ads | 3632facd08e9018b68ef6fe92f3361779496308976017a5c66ab0647c71fb796 |
| src/features/links/components/links-campaign-form.tsx | واجهة | ../services/links-sector-api, ./links-panel-styles | 70f9d174bf939367ea0df4ad365b94ef2f92fd87c1fbf27f641f2d0ce24f612b |
| src/features/links/components/links-campaigns-panel.tsx | واجهة | ../hooks/use-links-resource, ../services/links-errors, ../services/links-sector-api, ./links-campaign-form, ./links-panel-styles | 7ce5ab09cc342257006377d1dbf9a3cc803a342d622db0cbd071cf5ed8e67c4b |
| src/features/links/components/links-invite-listener.tsx | واجهة | ../hooks/use-links-invite-listener | 0e1cb3a063e2699857cc38327d12af1f76ba35155bbc54f2572d9de221ad825a |
| src/features/links/components/links-network-button.tsx | واجهة | ../hooks/use-links-network, ./links-network-dialog | e252c28c4db968d2b1596e1fdf4f6a7c805c1413b9128e896b9dc054db3709ba |
| src/features/links/components/links-network-dialog.tsx | واجهة | ../hooks/use-links-network, ../services/links-invite-storage, ./links-campaigns-panel, ./links-nucleus-panel | 185ea1ac8b5dd101977266b49499ad65b4d1e86909fa97f24d3cae6a6e6501f7 |
| src/features/links/components/links-nucleus-panel.tsx | واجهة | ../hooks/use-links-resource, ../services/links-errors, ../services/links-sector-api, ./links-panel-styles | 019701e9c6d67035ba6dade0ed2f61d350602507011babbb748a09180ccfb832 |
| src/features/links/components/links-panel-styles.ts | واجهة |  | 4847e9c3f9110c1f99fd3ea4f6bdbe973f87a202764912f6c4fce4b2e1d51431 |
| src/features/links/components/links-sector-ads.tsx | واجهة | ../services/links-sector-api | 60f14c57629f31103329139efaad7a8f75bd2c6c61568fda754cd1f6584ad6c5 |
| src/features/links/contract.ts | إعداد | ./services/links-api, ./services/links-invite-storage | d094890242ded1d8ed358bb698a8619b40212cba8bc2f6bbd87c0ed399c070bc |
| src/features/links/hooks/use-links-invite-listener.ts | منطق الشاشة | ../services/links-api, ../services/links-invite-storage | a222091c7143f5585564859dd552fc34005ebe3d30d19f6c5d6e65eba89f4d61 |
| src/features/links/hooks/use-links-network.ts | منطق الشاشة | ../services/links-api, ../services/links-invite-storage | 8d0cb1f3e7e3d374b6491551b48b2832ba8bbabca163a859954c7158b5adb4e3 |
| src/features/links/hooks/use-links-resource.ts | منطق الشاشة | ../services/links-api | 7d2a63d79e0cb0079368a11d28351aba555f5488fea2f3ff44b21f345b84718d |
| src/features/links/services/links-api.ts | خدمة | ./links-invite-storage | 554b1a8cb0fbb332cbc62239d232f768b7e720d83d0f9ac8fc6f743b16ab60cd |
| src/features/links/services/links-errors.ts | خدمة |  | 3ea6e9ceb8efc4cd3e5d120c3b04c9ad70f07bcd648267891d1061dc927fa1c4 |
| src/features/links/services/links-invite-storage.test.ts | اختبار وحدة | ./links-invite-storage | 2a9fc8e2948a27c33db93b0f40773f45908ad27fe9be537185f8bf0dd8d90c69 |
| src/features/links/services/links-invite-storage.ts | خدمة |  | b8b1ee7931b7184e0075eea3c0a9d0f1bab7a6689e7d4d9e6a8fe77484399e29 |
| src/features/links/services/links-sector-api.ts | خدمة | ./links-api | e402a7cfaf8ba0cc2f75bd3d891cf7948e1916652954ee9f71a51818769f5b98 |
| src/features/referral/services/captain-favorite-riders.ts | خدمة | ./referral-types | 9834ce637d667f62ae5dd5f8a9faf85bc95e6db8677d6847e2e1d1b6b0be6f8b |
| src/features/rider/components/offer-gallery.tsx | واجهة | ../services/rider-offer-ranking, ./offer-gallery/offer-card, ./offer-gallery/offer-gallery-shared | 0f63c83a5ff2034ec951575939466ae3d75c556e00eb8e3f7e3ca041807c7a16 |
| src/features/rider/components/rider-shell-styles.ts | واجهة |  | 8e45abe178ceb9d24e8ce741a01b16ed2edb2bf56fceddb16082d03be87d67cf |
| src/features/rider/components/rider-shell.tsx | واجهة | ../hooks/use-rider-operations, ./app-sidebar, ./desktop-rider-sidebar, ./rider-security-screens, ./rider-shell-styles, @/features/links/components/contract | ef7ab70f5bd08150eda12b7a02affe8ceec151ff70438192d05025eb648e576c |
| src/features/rider/services/rider-offer-ranking.test.ts | اختبار وحدة | ./rider-offer-ranking | 693647b8e131be4d4fdded87ad9ac9a766bb376bd2a09f916e8cc1a8efdaac76 |
| src/features/rider/services/rider-offer-ranking.ts | خدمة | ../components/offer-card/offer-card-shared, ./rider-offer-fields, ./rider-view-format | 5d6347809f315d699a4906781118d97539221e87114614e658282d882cdc7717 |
| src/server/cron/purge-72h-ledger.ts | إعداد | ../../lib/supabase-admin | 1bc16d1d6c38dbfc65149269952b49318cf200ad0a213a539461c3a5e4e4d352 |
| supabase/migrations/20261216120000_links_phase1_schema_baseline.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | df70447c7799812f5fced7c643f7aa4a27cf2877b6fb88b5e74731e59c5777ca |
| supabase/migrations/20261216121000_links_phase1_hardening.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | aeceb9a4ad84d5fcab2440fbdddf4f9f3d78ec72dd55020163f24b97be5c7e96 |
| supabase/migrations/20261221090000_links_phase3_invites_groups.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | 07e33fd3d220e40ec7e69b4da5ab8af90c5ba58632dae9be47758fcd33c7e459 |
| supabase/migrations/20261222090000_favorites_insert_policy_fix.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | 69de981c5735df7f6b6869f8795bfa0425dab753c7d0a5be0761bd16d649d6fc |
| supabase/migrations/20261222093000_links_invites_new_accounts_only.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | c3451bc4f31ee5fa2a5a4faaf4ee6bbf2b872c0e601956833b985dc2076e0156 |
| supabase/migrations/20261222100000_links_phase5_nuclei.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | e786ab2c9bb7d561f3cce1daf8544a3f84d92285e8a3abaf00ed33c1dd7a387d |
| supabase/migrations/20261223090000_links_phase6_distribution.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | 4a5c3d06fe527af43159bb90e9a2fdfc60edb6bd4415849dfd6ba70e3d739ac9 |
| supabase/migrations/20261223100000_rank_order_bronze_below_silver.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | 686d03ab63339ead590950eaa88254f7c78403449fef4044426767a6bfaf2d82 |
| supabase/migrations/20261224090000_links_phase7_rank_reviews_screening.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | 9b013250c12e255f1bfbc5feb46462921dd07ec77f1abe974a04278b127e5030 |
| supabase/tests/favorites-insert/10_favorites.test.sql | اختبار قاعدة بيانات |  | 06f82b6900e8be5814e2f53d80126f771c2472886f67e4b975c745c2a34d1065 |
| supabase/tests/links-phase3/00_stub.sql | اختبار قاعدة بيانات |  | d8d232d762baedfb25c18b3f07a051c4eb44c5e0999140f0d3055f92f5d0d0d0 |
| supabase/tests/links-phase3/10_phase3.test.sql | اختبار قاعدة بيانات |  | 889e44b455d1fe89cc0c97b9531f77303f48a15945e9a788ec3022b5324475a0 |
| supabase/tests/links-phase3/20_new_accounts_only.test.sql | اختبار قاعدة بيانات |  | 51dfa786862a67ba79f16243e9cc01549dc5e4fa737ac747164b549e79c72f1f |
| supabase/tests/links-phase3/30_nuclei.test.sql | اختبار قاعدة بيانات |  | 730cb670c8ce96b29cf638d3457e26875d074d598af73ea5406733618e3b503f |
| supabase/tests/links-phase3/40_distribution.test.sql | اختبار قاعدة بيانات |  | 5208ca6c2a339b88d29354f336339b151973ae485ff6a9571cde0df2224f002f |
| supabase/tests/links-phase3/50_rank.test.sql | اختبار قاعدة بيانات |  | 40edad03f4d85def4df123557e7bd8a47ce74bc45cbb5352af0dc8ef3674f166 |
| supabase/tests/links-phase3/README.md | اختبار قاعدة بيانات |  | 6464a61b29486d69cb8aa479ccbe29ee615947d4c3589470674f052f0697fc9d |
| supabase/tests/links/00_live_stub.sql | اختبار قاعدة بيانات |  | d1e10c155a08969d4746749c19f8f08646d11a6b822cee4df88208fcb07c26c5 |
| supabase/tests/links/05_live_flush_stub.sql | اختبار قاعدة بيانات |  | 0d418c6bed1a0941650f61bb8bc62120bc61f146576e8c86e23f9ba435336c90 |
| supabase/tests/links/10_phase1.test.sql | اختبار قاعدة بيانات |  | 5240942705b6fc2ac372b201ee0a0127ec1cd556b54d739557f10b9c19d9bc73 |
| supabase/tests/links/README.md | اختبار قاعدة بيانات |  | 28568a227a03f4219903065f3d47a6fac8b6b138e446acf22372f447d347c48f |
| src/app/api/cron/weekly-digest/route.ts | واجهة سيرفر | ./send-sector-digest | 2f91cc5e8431de8f01e1d97a2e6e1c0668542faf653f5768e0ed31b855378e6d |
| src/app/api/cron/weekly-digest/sector-digest.ts | واجهة سيرفر |  | 0e0216a2ec87e668fe0238ef1220b197ec19c80b85025f497691102bbf066c79 |
| src/app/api/cron/weekly-digest/send-sector-digest.ts | واجهة سيرفر | ./sector-digest | 4be0b91994039347cc3d8d725fbba2d8f2b9b239cef1a9049e0e00f61522eba1 |
| src/app/api/cron/weekly-digest/sector-digest.test.ts | اختبار وحدة | ./sector-digest | 50cec5472c0af2b7f690bee8c24d6c9081757089d8b4a07b731b39ff857163ba |
| src/features/links/components/links-activity-log.tsx | واجهة | ../services/links-sector-api | fff04f04c1e867d9939a7984d539accb21c59bfc60332b642cdee6b8bf431510 |
| src/features/account/components/history-tab/history-captain-view.tsx | واجهة | @/features/links/components/contract | aba7dbaf30aa39cd89e4bb1d860da23bcc284c8e7a88f4778879ea10deb8f813 |
| supabase/migrations/20261225090000_links_activity_log.sql | هجرة قاعدة بيانات | الهجرات الأقدم منها | e880b787f7df29a15a86ab7c4638932f32de803a764a4774477ce2aca799fdc2 |
| supabase/tests/links-phase3/60_activity.test.sql | اختبار قاعدة بيانات |  | ad069b3530be3016fe876f43e8194ac4619230137d3f7ed7008656099a945644 |
| src/features/admin/components/admin/panels/links-sector/links-admin-labels.ts | واجهة |  | 5731e18153b81cbc75bed1fd24ae34233eb44b2fc6cd6633fb9087e6fd32a2c6 |
