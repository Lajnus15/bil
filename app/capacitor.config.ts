import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'se.korjournal.app',
  appName: 'Körjournal',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#1e4e8c',
  },
  plugins: {
    // Native HTTP används inte – all trafik till Pi:n går via vårt eget PiPlugin (certifikatpinning).
    CapacitorHttp: { enabled: false },
  },
};

export default config;
