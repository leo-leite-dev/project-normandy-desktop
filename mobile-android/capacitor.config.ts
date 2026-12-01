import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.normandy.mobile',
  appName: 'Normandy Mobile',
  webDir: 'dist',
  server: { cleartext: false, allowNavigation: [] },
  android: {
    allowMixedContent: false,
  },
};

export default config;
