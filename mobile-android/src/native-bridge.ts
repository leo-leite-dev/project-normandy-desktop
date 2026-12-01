import { registerPlugin } from '@capacitor/core';
import type { MobileBridgePlugin } from '@normandy/capacitor-mobile-bridge';

export const nativeBridge = registerPlugin<MobileBridgePlugin>('NormandyBridge');
