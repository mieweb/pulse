import { Platform } from 'react-native';

import type { IconName } from '@/components/icon';

import { getIOSSetupCapabilities } from './capabilities';

export type GuideId =
  | 'camera-control'
  | 'action-button'
  | 'lock-screen-widget'
  | 'lock-screen-control'
  | 'control-center'
  | 'screen-recording';

export type GuidePhoto = { source: number; description: string };
type GuideStep = { title: string; instruction: string; photo?: GuidePhoto };
export type SetupGuide = {
  id: GuideId;
  title: string;
  summary: string;
  icon: IconName;
  appleHelp: string;
  cover?: GuidePhoto;
  steps: GuideStep[];
};

const actionSettings = {
  source: require('../../../docs/images/ios-camera/action-settings.jpg'),
  description: 'Action Button circled at the top of the Settings search results.',
};
const actionAssigned = {
  source: require('../../../docs/images/ios-camera/action-pulse-camera.jpg'),
  description: 'The Controls option in Action Button settings shows Pulse Camera selected.',
};
const widgetGallery = {
  source: require('../../../docs/images/ios-camera/widget-family.jpg'),
  description: 'The widget gallery shows a circular Pulse Camera widget. Tap the widget to add it.',
};
const widgetPlaced = {
  source: require('../../../docs/images/ios-camera/widget-placed.jpg'),
  description: 'The small circular Pulse mark in the widget row under the Lock Screen clock.',
};
const lockScreen = {
  source: require('../../../docs/images/ios-camera/lock-screen-after.jpg'),
  description: 'The Pulse mark in the lower-left control slot of the Lock Screen.',
};
const controlGallery = {
  source: require('../../../docs/images/ios-camera/control-gallery-after.jpg'),
  description: 'Searching for Pulse in Add a Control shows the Pulse Camera control.',
};
const controlCenter = {
  source: require('../../../docs/images/ios-camera/control-center.jpg'),
  description: 'The small Pulse Camera button has been added to Control Center.',
};
const recorder = {
  source: require('../../../docs/images/ios-camera/standard-recorder.jpg'),
  description: 'The Pulse recorder with a round red shutter near the bottom center.',
};

const editWallpaper =
  'Touch and hold the Lock Screen, unlock if asked, and tap Customize. If iOS asks which screen to edit, choose Lock Screen.';
const lockHelp = 'https://support.apple.com/guide/iphone/iph4d0e6c351/ios';

const action: SetupGuide = {
  id: 'action-button',
  cover: actionAssigned,
  title: 'Action button',
  summary: 'Hold the button above the volume keys to open the recorder.',
  icon: 'bolt.fill',
  appleHelp: 'https://support.apple.com/en-us/guide/iphone/iphe89d61d66/ios',
  steps: [
    {
      title: 'Find Action Button in Settings',
      instruction: 'Open Settings and search for “Action.” Tap Action Button in the results.',
      photo: actionSettings,
    },
    {
      title: 'Assign Pulse Camera',
      instruction:
        'Swipe across the button options to Controls. Tap Choose a Control, or the current control name. Search for Pulse and select Pulse Camera.',
      photo: actionAssigned,
    },
    {
      title: 'Hold to open your recorder',
      instruction:
        'Hold the upper-left Action button to open Pulse Camera, then release it. Once you see the preview, hold the round shutter to record a beat and release to finish. Beats recorded while locked become a new project when you return to Pulse.',
      photo: recorder,
    },
  ],
};

const bottomControl: SetupGuide = {
  id: 'lock-screen-control',
  cover: lockScreen,
  title: 'Lock Screen control',
  summary: 'Open Pulse from either bottom corner of the Lock Screen.',
  icon: 'lock.fill',
  appleHelp: lockHelp,
  steps: [
    { title: 'Edit the Lock Screen', instruction: editWallpaper },
    {
      title: 'Choose a bottom corner',
      instruction:
        'Tap the minus on the control you want to replace, then tap the plus in its slot. Search for Pulse, choose Pulse Camera, and tap Done.',
      photo: controlGallery,
    },
    {
      title: 'Press and hold to capture',
      instruction:
        'On your Lock Screen, press and hold the Pulse mark in that corner. Hold the round shutter to capture a beat and release. Finished beats appear along the bottom. Unlock and open Pulse to find this session in a new project.',
      photo: lockScreen,
    },
  ],
};

export function availableSetupGuides(): SetupGuide[] {
  const capabilities = getIOSSetupCapabilities();
  const isPad = Platform.OS === 'ios' && Platform.isPad;
  const iosMajor = parseInt(String(Platform.Version), 10);
  const guides: SetupGuide[] = [];
  if (capabilities.actionButton === 'supported') guides.push(action);
  if (capabilities.lockScreenWidget) {
    guides.push({
      id: 'lock-screen-widget',
      cover: widgetPlaced,
      title: 'Lock Screen widget',
      summary: isPad
        ? 'Put a one-tap recorder in the widget area.'
        : 'Tap a small Pulse mark beneath the clock.',
      icon: 'rectangle.stack',
      appleHelp: isPad ? 'https://support.apple.com/guide/ipad/ipad782d4de8/ipados' : lockHelp,
      steps: [
        { title: 'Customize your wallpaper', instruction: editWallpaper },
        {
          title: 'Add the circular widget',
          instruction:
            'Tap Add Widgets or the existing widget row. Choose Pulse, then tap the circular Pulse Camera widget to place it. If the row is full, remove a widget first.',
          photo: widgetGallery,
        },
        {
          title: 'Tap the Pulse mark',
          instruction:
            'Close the widget picker, tap Done, and return to your Lock Screen. Tap the circular Pulse mark once and unlock if asked.',
          photo: widgetPlaced,
        },
      ],
    });
  }
  if (capabilities.cameraControl) {
    guides.push({
      id: 'camera-control',
      title: 'Camera Control',
      summary: 'Click the Camera Control on the right side of your iPhone to open Pulse.',
      icon: 'camera.fill',
      appleHelp: 'https://support.apple.com/guide/iphone/iph3940f00d2/ios',
      steps: [
        {
          title: 'Choose Pulse in Camera settings',
          instruction:
            'Open Settings, tap Camera, then Camera Control. Select Pulse as the camera app. Use the single or double click you chose there to open it.',
        },
        {
          title: 'Capture a beat',
          instruction:
            'Hold the round shutter to record video. Slide up to zoom in or down to zoom out. Release to finish. In the unlocked app, tap the shutter for a photo or choose More → Record video for hands-free recording.',
        },
        {
          title: 'Choose where the next beat goes',
          instruction:
            'With Pulse unlocked and clips in the recorder, lightly press Camera Control to show Insert Position. Slide to Start, a beat, or End. For example, Before Crossing puts your next take immediately before the beat named Crossing. Fully press and hold to record there. You can also tap a gap in the clip strip.',
        },
        {
          title: 'Find your locked recordings',
          instruction:
            'While locked, each finished beat appears in the strip at the bottom. Unlock and open Pulse to find the beats together in a new project.',
        },
      ],
    });
  }
  if (capabilities.lockScreenControl) guides.push(bottomControl);
  const openControls = capabilities.hasHomeButton
    ? 'Swipe up from the bottom edge of your iPhone to open Control Center.'
    : 'Swipe down from the top-right corner to open Control Center.';
  if (capabilities.controlCenter) {
    guides.push({
      id: 'control-center',
      cover: controlCenter,
      title: 'Control Center',
      summary: 'Reach the camera while you’re using another app.',
      icon: 'slider.horizontal.3',
      appleHelp: isPad
        ? 'https://support.apple.com/guide/ipad/ipade572ca56/ipados'
        : 'https://support.apple.com/guide/iphone/iph59095ec58/ios',
      steps: [
        {
          title: 'Open the controls gallery',
          instruction: openControls + ' Tap the plus, then Add a Control.',
        },
        {
          title: 'Add Pulse Camera',
          instruction:
            'Type “Pulse” in the search field. Tap Pulse Camera to add it to your controls.',
          photo: controlGallery,
        },
        {
          title: 'Open Pulse with a tap',
          instruction:
            'Tap a blank area to finish editing. To switch from Apple Camera to Pulse, open Control Center and tap Pulse Camera.',
          photo: controlCenter,
        },
      ],
    });
  }
  if (capabilities.screenRecording) {
    guides.push({
      id: 'screen-recording',
      title: 'Record your screen',
      summary: 'Capture something in another app and add it to your project.',
      icon: 'record.circle',
      appleHelp: 'https://support.apple.com/en-us/102653',
      steps: [
        {
          title: 'Choose the project for your beat',
          instruction:
            'Open or create the project you want in Pulse, then switch to the app you want to show. Pulse remembers which project should receive your next screen recording.',
        },
        {
          title: 'Find Screen Recording',
          instruction:
            openControls +
            (iosMajor >= 18
              ? ' If the Screen Recording control is missing, tap the plus, tap Add a Control, and add Screen Recording.'
              : ' To add Screen Recording, open Settings, choose Control Center, and tap the plus next to Screen Recording.'),
        },
        {
          title: 'Send your screen to Pulse',
          instruction:
            'Touch and hold Screen Recording in Control Center. Select Pulse as the destination, turn on Microphone if you want to narrate, and tap Start Broadcast. After the countdown, show what you want to capture. You can also open this picker from a Pulse project by tapping +, then Screen in its editor or recorder.',
        },
        {
          title: 'Finish the beat',
          instruction:
            'Tap the red recording indicator, choose Stop, then return to Pulse. The recording appears as a clip in your project. If that project is gone or can’t accept clips, look for the recording in a new project.',
        },
      ],
    });
  }
  if (capabilities.actionButton === 'unknown' && capabilities.controlCenter) {
    guides.push({ ...action, title: 'If you have an Action button' });
  }
  return guides;
}
