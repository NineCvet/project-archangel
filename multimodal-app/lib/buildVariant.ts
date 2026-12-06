import Constants from 'expo-constants';
import { NativeModules, Platform } from 'react-native';
import { experimentVariants, type ExperimentVariant, type ExperimentVariantId } from './experimentCatalog';

export * from './experimentCatalog';

const qa = Platform.OS === 'android' ? NativeModules.ArchangelExperimentMetrics : undefined;
export const isNativeQaReplayBuild = qa?.qaReplay === true;
const qaVariant = isNativeQaReplayBuild && typeof qa.qaVariant === 'string' ? qa.qaVariant : '';
// The installed Expo config belongs to this APK even when Gradle reuses its JavaScript bundle.
const configuredVariant = Constants.expoConfig?.extra?.experimentVariant;
const requested = (qaVariant || (typeof configuredVariant === 'string' ? configuredVariant : 'BASE')).toUpperCase();
export const experimentVariant: ExperimentVariant = experimentVariants[requested as ExperimentVariantId] || experimentVariants.BASE;
export const isExperimentBuild = experimentVariant.id !== 'BASE';
