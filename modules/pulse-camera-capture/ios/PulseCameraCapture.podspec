Pod::Spec.new do |s|
  s.name             = 'PulseCameraCapture'
  s.version          = '1.0.0'
  s.summary          = 'Standalone Pulse camera controls and recovery of earlier Lock Screen recordings.'
  s.author           = 'Pulse'
  s.homepage         = 'https://github.com/mieweb/pulse'
  s.source           = { git: '' }
  s.platform         = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.weak_frameworks  = 'LockedCameraCapture'
  s.source_files     = '*.swift'
end
