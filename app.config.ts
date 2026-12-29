import { ExpoConfig, ConfigContext } from 'expo/config';

// Dev-only convenience: when OPEN_LLM_DEV_PREFILL=1 (see `npm run ios:dev`),
// the provider settings from .env are passed to the app so the setup screen
// is pre-filled. Release builds never include them.
export default ({ config }: ConfigContext): ExpoConfig => {
  const prefill = process.env.OPEN_LLM_DEV_PREFILL === '1';
  // Local simulator self-test builds only (`OPEN_LLM_SELFTEST=1`); never set for builds you install or ship.
  const selftest = process.env.OPEN_LLM_SELFTEST === '1';
  return {
    ...(config as ExpoConfig),
    extra: {
      ...config.extra,
      // Leave the entries out entirely when off: Expo's config loader turns `null` into `{}`.
      ...(prefill
        ? {
            devPrefill: {
              baseUrl: process.env.BASE_URL ?? null,
              apiKey: process.env.DEEPINFRA_API_KEY ?? null,
              tavilyKey: process.env.TAVILY_API_KEY ?? null,
            },
          }
        : {}),
      ...(selftest
        ? {
            selftest: {
              baseUrl: process.env.BASE_URL ?? null,
              apiKey: process.env.DEEPINFRA_API_KEY ?? null,
              tavilyKey: process.env.TAVILY_API_KEY ?? null,
            },
          }
        : {}),
    },
  };
};
