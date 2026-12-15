import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.passvault.app',
  appName: 'PassVault',
  webDir: 'www',
  backgroundColor: '#E8E8E4',
  plugins: {
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#E8E8E4'
    }
  }
};

export default config;
