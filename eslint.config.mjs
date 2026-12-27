import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

// V3 did not enable these three React compiler rules. Keep every finding
// visible on the exact pre-migration sources. New or edited files and a
// new dependency lock must satisfy the full Next.js 16 severity levels.
// Remove a row when repairing a file. Never refresh the list in CI.
const inherited = new Map([
  ['src/app/asi/operator-leads/page.tsx', ['5506b69949a796845c18e040ef64006abb4a9bafdf7bcdc0a87e49b890cf93df', 'effect']],
  ['src/app/dashboard/billing/UnifiedOrderPanel.tsx', ['ae011570625ddb2434b1bf21cdca9cb89e9d51d3b366a3333d680cf6a9e15b68', 'effect']],
  ['src/app/dashboard/booking-ops/page.tsx', ['08e0bc0a3f6f04e194fbc55ded07b2e749a0b5b225c94fbb14d463924fecfd4d', 'effect']],
  ['src/app/dashboard/bookings/page.tsx', ['583bbed2af78e47e43c7a30dbbd56966cdb7aa610a41020fe59b8a132aef4273', 'effect']],
  ['src/app/dashboard/communication/page.tsx', ['c9b6df6b31e160e621eebc55fa153c54028c6f6951e9f33a31942cb1b887e5d7', 'effect']],
  ['src/app/dashboard/communication/unidentified/page.tsx', ['fdab1c4008a7080b0473fb37f62b61e2c5811c2c13dac47e6d7f2d2218dcd46b', 'effect']],
  ['src/app/dashboard/control-center/MissionControlClient.tsx', ['4a2a1eaa847e3df9ea73b735b6d7f1623e38367bd64ac606ce839e7208e3c38b', 'effect']],
  ['src/app/dashboard/crm/CrmOwnerSetupPanel.tsx', ['0124688cdcfa8dbd9494adec215642946b24e12ef0b949b8f96bd83ac48551b9', 'effect']],
  ['src/app/dashboard/crm/CrmPageClient.tsx', ['601d2e614f49afedeea1d613f92cbf0018c68148873f0aa08677b01779cf1be9', 'effect']],
  ['src/app/dashboard/crm/CrmPilotChainActions.tsx', ['db4626571cf359fb5d53f87d146776661e6942d6d7d08927915c67e19749a8b7', 'effect,purity']],
  ['src/app/dashboard/crm/queue/CrmQueuePageClient.tsx', ['f8fc1b67bdd3ed4bfb9047d9ec4c4b0ea744f89d935812311f8ccc5db1fe74c3', 'effect,refs']],
  ['src/app/dashboard/development/DevelopmentConsoleClient.tsx', ['676f5933ee683e17579ab6e9f1ba1e0ca4154768c4b3f735438d1301d094dd2c', 'effect']],
  ['src/app/dashboard/engine-live/EngineLiveClient.tsx', ['9292a9c403b752bf8dc90afe72cc630968205224bf8e990cf98c838165b729b0', 'effect']],
  ['src/app/dashboard/engine-progress/EngineProgressClient.tsx', ['4b271d82aad288ecbeeba490b01b67263bddbf78a0355b436c1bb3763405551f', 'effect']],
  ['src/app/dashboard/onboarding/workspace.tsx', ['10ea36e943e18499cf7129a7ad1858d6b64aad14bf1c572467814b3289027c07', 'effect']],
  ['src/app/dashboard/ops/OpsPageClient.tsx', ['4f968d99c5531d7c99aaf0843586a9635821178f4be19cb4717b22b0b968b44e', 'effect']],
  ['src/app/dashboard/ops/OpsPilotParticipantsSection.tsx', ['4e2baf3b45d3c5342a16fe8b1924e45be9d7605330f5797c2b8c993bf451cf87', 'effect']],
  ['src/app/dashboard/properties/page.tsx', ['5d0f2c6b8b7dfb42c6dbcaf0efe9d6c5e5035a4c6f33eb6175a11e4987caf6ac', 'effect']],
  ['src/app/dashboard/properties/prepare/page.tsx', ['cc4a6d13762deba1734e051e2ddf4ec74256900b12f2dc19f1a166adcf0d2746', 'effect']],
  ['src/app/dashboard/property-knowledge/page.tsx', ['c468195991f49ac88636e7af0e720acde3c7acf8b5ef3f54f0d117ca8929573a', 'effect']],
  ['src/app/dashboard/reports/ReportsPageClient.tsx', ['103625ca228d5f34042535c48a83d5f2adc2853ff140349cc8d4eefe3d5b5b04', 'effect']],
  ['src/app/dashboard/reports/[reportId]/ReportPlaceholderClient.tsx', ['628abe84d9dfe38ac19a6de8727f8773090d4a3e536c059cbd5a36a271198fe4', 'effect']],
  ['src/app/dashboard/reservations/page.tsx', ['b061f8c8a1e376313616350d3c60a0a76e2bf9ce45dea6d779ff587cd0c8015c', 'effect']],
  ['src/app/dashboard/strigunov-gps/StrigunovGpsClient.tsx', ['6dee4ae0e4ec7634821f09d69d0b5b112f2eac9f8865b9977d168e505d4b9c24', 'effect']],
  ['src/app/guest-intake/[token]/page.tsx', ['db1cd5eeb16975bd81484e6ac17adb8e6a37f6fdc928f20cf7d2957100786e6d', 'effect']],
  ['src/app/pilot/PilotConsoleClient.tsx', ['479650ab5d630d22d90ab9d392f1222687e109ceb7da2c31c270e6aefcaf903f', 'effect']],
  ['src/components/LocationIntelligenceDemo.tsx', ['0516105b447602b4d8a9d866ad7c8a52bc49198dfb2a8fbf63580e81f09cf87d', 'effect,refs']],
  ['src/components/OnboardingPageContent.tsx', ['962639448f8211d3d8cb75b6a597cd724ad6fac5ccbdd5736b0c446015750a3f', 'effect']],
  ['src/components/booking-ops/AvailabilityOverbookingPanel.tsx', ['cfff88d43b54843dbbdb55b0c31d427864e67c00077d1fb9051845131b5febba', 'effect']],
  ['src/components/booking-ops/ChannelManagerImportPanel.tsx', ['82f7f9e5885bffddf2760011e4f3222cff9e53b8d0d1c03031de199d08e1e248', 'effect']],
  ['src/components/booking-ops/ChannelPublishingPreparationPanel.tsx', ['ec7f0289f6450949d91a6bd9cba7d3167f1ac0a03cfb6bdf6868b221d07f206e', 'effect']],
  ['src/components/booking-ops/LifecycleOrchestratorPanel.tsx', ['a639447c0f3c82ced42119fc9e8d1cc56c170fe1453a3620e3fb408e9abec616', 'effect']],
  ['src/components/booking-ops/ObjectSetupReadinessPanel.tsx', ['b1e89cd3d92eb74ca74cfa5fb1f5f0132243313798f7e9f00ddee0f773d43125', 'effect']],
  ['src/components/booking-ops/OpsAlertsPanel.tsx', ['0137924612d54eaf3197f0fd04759d3e2b07105e4ba123312d0174ec6b2c3544', 'effect']],
  ['src/components/booking-ops/PilotAutorunPanel.tsx', ['ff74054aa2b9e0ad6fc20229b5a3e0d47ab68dc9f6d62c2af9bf88ad2f16f71f', 'effect']],
  ['src/components/booking-ops/PricingIntelligencePanel.tsx', ['f9a0aac5b47cb959dfe9e6e83ed4dc78ce160604a3ffa4e3d6fba37ceeea2806', 'effect']],
  ['src/components/booking-ops/WorkerAssignmentPanel.tsx', ['a5c6427f563be535c53fd28bdab37792def48c3b3ab82ccf87fc500c0201ca2e', 'purity']],
  ['src/components/dashboard/ChannelManagerConnectionFlow.tsx', ['22c131b5482a3fe32e67f74ba8eb8c0651178a2c695281aba5be6154a13c639d', 'effect']],
  ['src/components/dashboard/RentalConnectionFlow.tsx', ['e5b33be2b29cc12a9de76910cf356202a7832da1432281dcbf85d36a060f023e', 'effect']],
  ['src/components/location/LocationCityEvents.tsx', ['91470e3e9a588e6f1361a047326f392029d4f1719a3fde9ba245d6c7440167a2', 'effect']],
  ['src/components/location/LocationConclusion.tsx', ['5089225bb6231076ee70efffd9b0b7b504a2a65e2b652e4969a37fe4790b571a', 'purity']],
  ['src/components/location/LocationDemandCalendar.tsx', ['ccd7e7b79d49df9ad15ef8c46f965b671408a8d388db01c857c98cfa40311877', 'effect']],
  ['src/components/location/LocationMarketOffers.tsx', ['1230545f2f91d3dcb004507f7055f7adfd90ec2549a0e0e9823a420d0a2c61c4', 'effect']],
  ['src/components/location/LocationSeasonalContext.tsx', ['9445d4325ae398471cc8f3264dad1ec40cb8a7a80b6f852fcc0143d2b8ca3b65', 'effect']],
  ['src/contexts/SessionContext.tsx', ['ef3912458508520c5ac88cd1c02fee6e6047dd8af8216ded600ce1a75e7d0cd6', 'effect']],
  ['src/i18n/LanguageProvider.tsx', ['5f12c1a0e2af33f8288190078586b75db75341432821162ea35911ff32719215', 'effect']],
  ['src/lib/development/use-task-polling.ts', ['e8c0b8f5acfc67aebd3ee978e145a3ac19a3ad979b0bfd472590f7eee263de77', 'refs']],
  ['src/lib/pilot/use-pilot-polling.ts', ['5c56ca92d9da708d1e3e004cb32a36fe91cd577c4a7c21a3d44b3bbe670882bb', 'refs']],
  ['src/theme/ThemeProvider.tsx', ['377f8beeaf0382d745d63318b75d4adc5bee140091cbb3b1cab1d2ae690f57bf', 'effect']],
]);
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originalLock = digest(resolve(import.meta.dirname, 'package-lock.json')) ===
  '5f6158d57e4119e271210695695f75f0f02a6980924fa549c70c360ffcbef942';
const migrationWarnings = originalLock ? [...inherited].map(([file, [hash, keys]]) => {
  const path = resolve(import.meta.dirname, file);
  const names = { effect: 'set-state-in-effect', refs: 'refs', purity: 'purity' };
  return {
    name: 'v3-migration/' + file,
    files: [candidate => candidate === path && digest(path) === hash],
    rules: Object.fromEntries(keys.split(',').map(key => ['react-hooks/' + names[key], 'warn'])),
  };
}) : [];

export default defineConfig([
  ...nextVitals,
  ...migrationWarnings,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    plugins: { '@typescript-eslint': tsPlugin },
  },
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts']),
]);
