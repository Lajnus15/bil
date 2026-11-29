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
    // Edge-to-edge (Android 15+): ikonfärg i statusfältet följer ljust/mörkt tema, och systemfältens
    // höjd ges till sidan som --safe-area-inset-* (används i style.css som --sat/--sab).
    SystemBars: { style: 'DEFAULT', insetsHandling: 'css' },
    // Native HTTP används inte – all trafik till Pi:n går via vårt eget PiPlugin (certifikatpinning).
    CapacitorHttp: { enabled: false },
  },
};

export default config;
