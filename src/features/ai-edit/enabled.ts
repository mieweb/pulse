import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { aiEditingEnabled } from './feature-flag';

export function isAiEditingEnabled(): boolean {
  return aiEditingEnabled(Platform.OS, Constants.expoConfig?.extra?.aiEditing);
}
