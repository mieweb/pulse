import { isPictureInPictureSupported } from 'expo-video';
import { Platform } from 'react-native';

// Only the standalone iOS app declares the background mode for video playback.
export const automaticPictureInPicture = Platform.OS === 'ios' && isPictureInPictureSupported();
