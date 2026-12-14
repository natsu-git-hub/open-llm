import { ExpoConfig, ConfigContext } from 'expo/config';

// Dev-only convenience: when OPEN_LLM_DEV_PREFILL=1 (see `npm run ios:dev`),
// the provider settings from .env are passed to the app so the setup screen
// is pre-filled. Release builds never include them.
export default ({ config }: ConfigContext): ExpoConfig => {
  const prefill = process.env.OPEN_LLM_DEV_PREFILL === '1';
  return {
    ...(config as ExpoConfig),
    extra: {
      ...config.extra,
      devPrefill: prefill
        ? { baseUrl: process.env.BASE_URL ?? null, apiKey: process.env.DEEPINFRA_API_KEY ?? null }
        : null,
    },
  };
};
