import { registerPlugin } from '@capacitor/core';
import type { MobileBridgePlugin } from './definitions';

export const NormandyBridge = registerPlugin<MobileBridgePlugin>('NormandyBridge');
export type { HealthResult, MobileBridgePlugin, PairResult } from './definitions';
